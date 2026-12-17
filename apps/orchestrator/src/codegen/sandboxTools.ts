import fs from "fs";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { isGitInternalPath, isValidFilePath, resolveSafePathNoSymlink } from "./pathSafety";
import type { ToolDefinition } from "./llmClient";
import { recordFileChange } from "../platform/diffTracker";

const execFileAsync = promisify(execFile);
const MAX_WRITE_FILE_BYTES = 512 * 1024; // 512 KB
const MAX_READ_OUTPUT_CHARS = 32_000;

export interface SecurityFinding {
  file: string;
  line: number;
  severity: "high" | "medium";
  rule: string;
  message: string;
}

export interface CheckRunResult {
  passed: boolean;
  skipped?: boolean;
  command: string;
  stdout: string;
  stderr: string;
}

export interface ToolExecutionResult {
  content: string;
  isError: boolean;
  modifiedFile?: string;
}

const SENSITIVE_ENV_KEYS = [
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "COHERE_API_KEY",
  "GITHUB_TOKEN",
  "GITHUB_APP_ID",
  "GITHUB_APP_PRIVATE_KEY",
  "DATABASE_URL",
  "ORCHESTRATOR_INTERNAL_SECRET",
  "LANGCHAIN_API_KEY",
  "JWT_SECRET",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN"
];

export function buildSafeCheckEnv(projectDir: string): NodeJS.ProcessEnv {
  const safeEnv: NodeJS.ProcessEnv = { ...process.env };
  for (const key of SENSITIVE_ENV_KEYS) {
    delete safeEnv[key];
  }
  safeEnv.PYTHONPATH = projectDir;
  return safeEnv;
}

export const SANDBOX_CODING_TOOLS: ToolDefinition[] = [
  {
    name: "list_files",
    description: "List all source, test, and configuration files in the project workspace with line counts.",
    inputSchema: {
      type: "object",
      properties: {},
      required: []
    }
  },
  {
    name: "read_file",
    description: "Read a file from the project workspace with line numbers. Use startLine/endLine to inspect specific sections.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative path to the file inside the project workspace." },
        startLine: { type: "number", description: "Optional 1-based start line number." },
        endLine: { type: "number", description: "Optional 1-based end line number (inclusive)." }
      },
      required: ["path"]
    }
  },
  {
    name: "edit_file",
    description: "Apply a surgical search-and-replace edit to an existing file. Prefer this over write_file for targeted bug fixes.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative path to the file to edit." },
        oldText: { type: "string", description: "Exact existing substring in the file to replace (must match uniquely)." },
        newText: { type: "string", description: "Replacement text." }
      },
      required: ["path", "oldText", "newText"]
    }
  },
  {
    name: "write_file",
    description: "Create a new file or completely replace an existing file when a full rewrite is strictly necessary.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative path to write." },
        content: { type: "string", description: "Full file contents." }
      },
      required: ["path", "content"]
    }
  },
  {
    name: "run_check",
    description: "Run an allowlisted verification check in the project workspace: 'build', 'lint', 'test', or 'security_scan'.",
    inputSchema: {
      type: "object",
      properties: {
        check: {
          type: "string",
          enum: ["build", "lint", "test", "security_scan"],
          description: "The verification check to run."
        }
      },
      required: ["check"]
    }
  }
];

export function listWorkspaceFiles(projectDir: string): Array<{ path: string; size: number }> {
  const results: Array<{ path: string; size: number }> = [];
  if (!fs.existsSync(projectDir)) return results;

  const walk = (dir: string, relBase: string) => {
    const entries = fs.readdirSync(dir);
    for (const entry of entries) {
      if (entry === ".git" || entry === ".valkyrie" || entry === "node_modules" || entry === ".next" || entry === "dist" || entry === "build" || entry === "__pycache__") {
        continue;
      }
      const fullPath = path.join(dir, entry);
      const relPath = relBase ? `${relBase}/${entry}` : entry;
      try {
        // Use lstatSync to avoid following symlinks outside workspace
        const stat = fs.lstatSync(fullPath);
        if (stat.isSymbolicLink()) continue;
        if (stat.isDirectory()) {
          walk(fullPath, relPath);
        } else if (stat.isFile()) {
          results.push({ path: relPath, size: stat.size });
        }
      } catch { }
    }
  };

  walk(projectDir, "");
  return results.sort((a, b) => a.path.localeCompare(b.path));
}

export function applySurgicalEdit(
  projectDir: string,
  filePath: string,
  oldText: string,
  newText: string,
  agentName: string = "Agent"
): ToolExecutionResult {
  if (!filePath || !isValidFilePath(filePath) || isGitInternalPath(filePath) || filePath.startsWith(".valkyrie/")) {
    return { content: `Error: Invalid file path '${filePath}'.`, isError: true };
  }
  const safePath = resolveSafePathNoSymlink(projectDir, filePath);
  if (!safePath || !fs.existsSync(safePath)) {
    return { content: `Error: File '${filePath}' does not exist or is unsafe.`, isError: true };
  }
  const stat = fs.lstatSync(safePath);
  if (!stat.isFile()) {
    return { content: `Error: '${filePath}' is not a regular file.`, isError: true };
  }
  if (!oldText) {
    return { content: "Error: oldText must be a non-empty string.", isError: true };
  }

  const current = fs.readFileSync(safePath, "utf-8");
  const firstIdx = current.indexOf(oldText);
  if (firstIdx === -1) {
    return {
      content: `Error: oldText not found in '${filePath}'. Use read_file to inspect exact lines before editing.`,
      isError: true
    };
  }
  const secondIdx = current.indexOf(oldText, firstIdx + 1);
  if (secondIdx !== -1) {
    return {
      content: `Error: oldText matched multiple locations in '${filePath}'. Include more surrounding context lines to make oldText unique.`,
      isError: true
    };
  }

  const updated = current.slice(0, firstIdx) + newText + current.slice(firstIdx + oldText.length);
  if (Buffer.byteLength(updated, "utf-8") > MAX_WRITE_FILE_BYTES) {
    return { content: `Error: Resulting file exceeds maximum allowed size (${MAX_WRITE_FILE_BYTES} bytes).`, isError: true };
  }
  fs.writeFileSync(safePath, updated, "utf-8");
  recordFileChange(projectDir, {
    filePath,
    agent: agentName,
    before: current,
    after: updated,
    reason: "Surgical edit"
  });
  return {
    content: `Successfully updated '${filePath}' (${current.length} -> ${updated.length} chars).`,
    isError: false,
    modifiedFile: filePath
  };
}

interface StaticSecurityRule {
  id: string;
  severity: "high" | "medium";
  pattern: RegExp;
  message: string;
  ignoreTestFiles?: boolean;
}

const STATIC_SECURITY_RULES: StaticSecurityRule[] = [
  {
    id: "HARDCODED_SECRET",
    severity: "high",
    pattern: /(?:api[_-]?key|secret[_-]?key|password|private[_-]?key|token)\s*[:=]\s*["'](?:sk-[A-Za-z0-9_-]{12,}|AIza[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})["']/i,
    message: "Hardcoded credential or cloud/API secret literal detected."
  },
  {
    id: "XSS_DANGEROUS_HTML",
    severity: "high",
    pattern: /dangerouslySetInnerHTML\s*=|innerHTML\s*=/,
    message: "Direct raw HTML injection sink detected; prefer safe DOM/React escaping."
  },
  {
    id: "CODE_INJECTION_EVAL",
    severity: "high",
    pattern: /\beval\s*\(|new\s+Function\s*\(/,
    message: "Dynamic code evaluation (eval / new Function) detected."
  },
  {
    id: "SHELL_INJECTION",
    severity: "high",
    pattern: /(?:child_process.*exec\s*\(\s*`|os\.system\s*\(\s*f["']|subprocess\.(?:run|Popen|call)\s*\([^)]*shell\s*=\s*True)/,
    message: "Potential command injection via shell interpolation or shell=True."
  },
  {
    id: "SQL_INJECTION_FORMAT",
    severity: "high",
    pattern: /(?:SELECT|INSERT|UPDATE|DELETE)\b[^;\n]*(?:\$\{|\+\s*\w+|%\s*\(|f["'][^"']*\{)/i,
    message: "Potential SQL injection via string interpolation/concatenation instead of parameterized queries.",
    ignoreTestFiles: true
  },
  {
    id: "INSECURE_TLS",
    severity: "high",
    pattern: /InsecureSkipVerify\s*:\s*true|NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*["']?0["']?|verify\s*=\s*False/,
    message: "TLS certificate verification is disabled."
  },
  {
    id: "WEAK_HASH_PASSWORD",
    severity: "medium",
    pattern: /(?:md5|sha1)\s*\([^)]*password/i,
    message: "Weak hash algorithm (MD5/SHA1) used with password data; use bcrypt/argon2/scrypt."
  },
  {
    id: "INSECURE_DESERIALIZATION",
    severity: "high",
    pattern: /\b(?:pickle|marshal)\s*\.\s*loads?\s*\(|\byaml\.load\s*\((?![^)]*SafeLoader)/,
    message: "Unsafe deserialization detected (pickle/marshal/yaml.load without SafeLoader)."
  },
  {
    id: "GO_SHELL_COMMAND",
    severity: "high",
    pattern: /exec\.Command\s*\(\s*["'](?:\/bin\/)?(?:sh|bash|zsh)["']\s*,\s*["']-c["']/,
    message: "Shell command execution via exec.Command('sh', '-c', ...) detected; pass arguments directly without a shell."
  },
  {
    id: "HARDCODED_JWT_SECRET",
    severity: "high",
    pattern: /\b(?:JWT_SECRET|jwtSecret)\s*[:=]\s*["'][^"']{6,}["']/,
    message: "Hardcoded JWT signing secret detected; load secrets from environment variables.",
    ignoreTestFiles: true
  }
];

/**
 * Deterministic static OWASP security scanner across generated workspace code files.
 */
export function runStaticSecurityScan(projectDir: string): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  const files = listWorkspaceFiles(projectDir);
  const codeExts = new Set([".go", ".ts", ".tsx", ".js", ".jsx", ".py", ".java", ".cs", ".cpp", ".c", ".rb", ".php"]);

  for (const f of files) {
    if (f.path.startsWith("docs/")) continue;
    const ext = path.extname(f.path).toLowerCase();
    if (!codeExts.has(ext)) continue;

    const fullPath = resolveSafePathNoSymlink(projectDir, f.path);
    if (!fullPath) continue;

    const isTestFile = f.path.toLowerCase().includes("test") || f.path.toLowerCase().includes("spec");
    let content = "";
    try {
      content = fs.readFileSync(fullPath, "utf-8");
    } catch {
      continue;
    }

    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      for (const rule of STATIC_SECURITY_RULES) {
        if (rule.ignoreTestFiles && isTestFile) continue;
        if (rule.pattern.test(line)) {
          findings.push({
            file: f.path,
            line: i + 1,
            severity: rule.severity,
            rule: rule.id,
            message: rule.message
          });
        }
      }
    }
  }

  return findings;
}

function getAllowlistedCommand(
  projectDir: string,
  language: string,
  check: "build" | "lint" | "test"
): { bin: string; args: string[] } | null {
  // Security: Executing arbitrary LLM-generated runtime tests directly on the orchestrator host
  // is disabled by default; defer runtime tests to the isolated QA Runner container unless explicitly opted in.
  if (check === "test" && process.env.ALLOW_LOCAL_CODE_EXECUTION !== "true") {
    return null;
  }

  const lang = language.toLowerCase();
  if (lang === "go" || fs.existsSync(path.join(projectDir, "go.mod"))) {
    if (check === "build") return { bin: "go", args: ["build", "./..."] };
    if (check === "lint") return { bin: "go", args: ["vet", "./..."] };
    return { bin: "go", args: ["test", "-v", "./..."] };
  }
  if (lang === "typescript" || lang === "javascript" || fs.existsSync(path.join(projectDir, "package.json"))) {
    if (check === "build") {
      if (fs.existsSync(path.join(projectDir, "tsconfig.json"))) {
        return { bin: "npx", args: ["--no-install", "tsc", "--noEmit"] };
      }
      return null;
    }
    if (check === "test") {
      // Never execute arbitrary package.json "test" shell scripts on the orchestrator host
      const testFile = listWorkspaceFiles(projectDir).find(f => f.path.endsWith(".test.js") || f.path === "test.js");
      if (testFile) {
        const safeTest = resolveSafePathNoSymlink(projectDir, testFile.path);
        if (safeTest) return { bin: "node", args: [safeTest] };
      }
      return null;
    }
    return null;
  }
  if (lang === "python" || fs.existsSync(path.join(projectDir, "requirements.txt"))) {
    if (check === "build" || check === "lint") {
      return { bin: "python3", args: ["-m", "compileall", "-q", "."] };
    }
    return { bin: "python3", args: ["-m", "unittest", "discover", "-v"] };
  }
  if (lang === "java" || fs.existsSync(path.join(projectDir, "pom.xml"))) {
    if (check === "build" || check === "lint") return { bin: "mvn", args: ["-q", "compile"] };
    return { bin: "mvn", args: ["-q", "test"] };
  }
  if (lang === "csharp") {
    if (check === "build" || check === "lint") return { bin: "dotnet", args: ["build", "--nologo"] };
    return { bin: "dotnet", args: ["test", "--nologo"] };
  }
  if (lang === "cpp") {
    if (check === "build" || check === "lint") return { bin: "cmake", args: ["--build", "build"] };
    return { bin: "ctest", args: ["--test-dir", "build", "--output-on-failure"] };
  }
  return null;
}

/**
 * Runs an allowlisted build/lint/test check directly inside projectDir without shell interpolation.
 * If the language toolchain binary is not installed in the orchestrator host, returns skipped=true
 * so the pipeline cleanly delegates execution to the multi-language QA Runner container.
 */
export async function runAllowlistedCheck(
  projectDir: string,
  language: string,
  check: "build" | "lint" | "test" | "security_scan"
): Promise<CheckRunResult> {
  if (check === "security_scan") {
    const findings = runStaticSecurityScan(projectDir);
    if (findings.length === 0) {
      return {
        passed: true,
        command: "static-security-scan",
        stdout: "Static security scan passed: 0 high/medium findings.",
        stderr: ""
      };
    }
    const report = findings
      .map(f => `[${f.severity.toUpperCase()}] ${f.file}:${f.line} (${f.rule}) - ${f.message}`)
      .join("\n");
    return {
      passed: false,
      command: "static-security-scan",
      stdout: "",
      stderr: `Static security scan found ${findings.length} issue(s):\n${report}`
    };
  }

  const cmd = getAllowlistedCommand(projectDir, language, check);
  if (!cmd) {
    return {
      passed: true,
      skipped: true,
      command: `${language}:${check}`,
      stdout: `No local ${check} command configured for ${language}; deferring to QA Runner.`,
      stderr: ""
    };
  }

  const display = `${cmd.bin} ${cmd.args.join(" ")}`;
  try {
    const { stdout, stderr } = await execFileAsync(cmd.bin, cmd.args, {
      cwd: projectDir,
      timeout: 30_000,
      maxBuffer: 5 * 1024 * 1024,
      env: buildSafeCheckEnv(projectDir)
    });
    return {
      passed: true,
      command: display,
      stdout: (stdout || "").slice(0, 6000),
      stderr: (stderr || "").slice(0, 6000)
    };
  } catch (err: any) {
    // Missing local compiler binary (ENOENT) should not fail orchestrator — defer to QA runner container
    if (err && (err.code === "ENOENT" || String(err.message || "").includes("ENOENT"))) {
      return {
        passed: true,
        skipped: true,
        command: display,
        stdout: `Local binary '${cmd.bin}' not installed in orchestrator host; deferring ${check} to QA Runner container.`,
        stderr: ""
      };
    }
    return {
      passed: false,
      command: display,
      stdout: String(err.stdout || "").slice(0, 6000),
      stderr: String(err.stderr || err.message || "Check failed").slice(0, 6000)
    };
  }
}

export async function executeSandboxTool(
  projectDir: string,
  language: string,
  toolName: string,
  input: Record<string, unknown>,
  agentName: string = "Agent"
): Promise<ToolExecutionResult> {
  if (toolName === "list_files") {
    const files = listWorkspaceFiles(projectDir);
    if (files.length === 0) {
      return { content: "(workspace is empty)", isError: false };
    }
    const listing = files.map(f => `${f.path} (${f.size} bytes)`).join("\n");
    return { content: listing, isError: false };
  }

  if (toolName === "read_file") {
    const filePath = String(input.path || "").trim();
    if (!filePath || !isValidFilePath(filePath) || isGitInternalPath(filePath)) {
      return { content: `Error: Invalid file path '${filePath}'.`, isError: true };
    }
    const safePath = resolveSafePathNoSymlink(projectDir, filePath);
    if (!safePath || !fs.existsSync(safePath)) {
      return { content: `Error: File '${filePath}' not found.`, isError: true };
    }
    const stat = fs.lstatSync(safePath);
    if (!stat.isFile()) {
      return { content: `Error: '${filePath}' is not a regular file.`, isError: true };
    }
    const content = fs.readFileSync(safePath, "utf-8");
    const lines = content.split(/\r?\n/);
    const start = Math.max(1, Number(input.startLine) || 1);
    const end = Math.min(lines.length, Number(input.endLine) || Math.min(lines.length, start + 249));
    let slice = lines
      .slice(start - 1, end)
      .map((line, idx) => `${start + idx}: ${line}`)
      .join("\n");
    if (slice.length > MAX_READ_OUTPUT_CHARS) {
      slice = slice.slice(0, MAX_READ_OUTPUT_CHARS) + "\n...[truncated; use narrower startLine/endLine]";
    }
    return {
      content: `File: ${filePath} (lines ${start}-${end} of ${lines.length})\n${slice}`,
      isError: false
    };
  }

  if (toolName === "edit_file") {
    return applySurgicalEdit(
      projectDir,
      String(input.path || "").trim(),
      String(input.oldText || ""),
      String(input.newText || ""),
      agentName
    );
  }

  if (toolName === "write_file") {
    const filePath = String(input.path || "").trim();
    const content = typeof input.content === "string" ? input.content : "";
    if (!filePath || !isValidFilePath(filePath) || isGitInternalPath(filePath) || filePath.startsWith(".valkyrie/")) {
      return { content: `Error: Invalid file path '${filePath}'.`, isError: true };
    }
    if (Buffer.byteLength(content, "utf-8") > MAX_WRITE_FILE_BYTES) {
      return { content: `Error: File content exceeds maximum allowed size (${MAX_WRITE_FILE_BYTES} bytes).`, isError: true };
    }
    const safePath = resolveSafePathNoSymlink(projectDir, filePath);
    if (!safePath) {
      return { content: `Error: Rejected unsafe path '${filePath}'.`, isError: true };
    }
    const previousContent = fs.existsSync(safePath) ? fs.readFileSync(safePath, "utf-8") : "";
    fs.mkdirSync(path.dirname(safePath), { recursive: true });
    fs.writeFileSync(safePath, content, "utf-8");
    recordFileChange(projectDir, {
      filePath,
      agent: agentName,
      before: previousContent,
      after: content,
      reason: previousContent ? "File rewritten" : "File created"
    });
    return {
      content: `Wrote ${content.length} chars to '${filePath}'.`,
      isError: false,
      modifiedFile: filePath
    };
  }

  if (toolName === "run_check") {
    const check = String(input.check || "build") as "build" | "lint" | "test" | "security_scan";
    if (!["build", "lint", "test", "security_scan"].includes(check)) {
      return { content: `Error: Unsupported check '${check}'. Use build, lint, test, or security_scan.`, isError: true };
    }
    const res = await runAllowlistedCheck(projectDir, language, check);
    const statusLabel = res.skipped ? "SKIPPED" : res.passed ? "PASSED" : "FAILED";
    const output = [
      `Check: ${check} (${res.command}) -> ${statusLabel}`,
      res.stdout ? `[STDOUT]\n${res.stdout}` : "",
      res.stderr ? `[STDERR]\n${res.stderr}` : ""
    ].filter(Boolean).join("\n\n");
    return { content: output, isError: !res.passed };
  }

  return { content: `Error: Unknown tool '${toolName}'.`, isError: true };
}
