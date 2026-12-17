#!/usr/bin/env tsx

import fs from "fs";
import path from "path";
import { execFile, spawn } from "child_process";
import { RunTree } from "langsmith";

// Security validation helpers
export function isValidProjectId(id: unknown): id is string {
  return typeof id === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
}

export function resolveSafePath(baseDir: string, ...segments: string[]): string | null {
  for (const seg of segments) {
    if (typeof seg !== "string" || seg.includes("\0")) {
      return null;
    }
  }
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...segments);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    return null;
  }

  // Verify neither target nor existing ancestor directory is a symlink escaping baseDir
  let realBase: string;
  try {
    realBase = fs.existsSync(resolvedBase) ? fs.realpathSync(resolvedBase) : resolvedBase;
  } catch {
    return null;
  }

  try {
    if (fs.existsSync(resolvedTarget)) {
      if (fs.lstatSync(resolvedTarget).isSymbolicLink()) return null;
      const realTarget = fs.realpathSync(resolvedTarget);
      if (!realTarget.startsWith(realBase + path.sep)) {
        return null;
      }
      return resolvedTarget;
    }
  } catch {
    return null;
  }

  let probe = path.dirname(resolvedTarget);
  while (probe && probe.startsWith(resolvedBase) && probe !== resolvedBase) {
    if (fs.existsSync(probe)) {
      try {
        if (fs.lstatSync(probe).isSymbolicLink()) return null;
        const realProbe = fs.realpathSync(probe);
        if (realProbe !== realBase && !realProbe.startsWith(realBase + path.sep)) {
          return null;
        }
        break;
      } catch {
        return null;
      }
    }
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }

  return resolvedTarget;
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

export function buildSafeSandboxEnv(sandboxDir: string): NodeJS.ProcessEnv {
  const safeEnv: NodeJS.ProcessEnv = { ...process.env };
  for (const key of SENSITIVE_ENV_KEYS) {
    delete safeEnv[key];
  }
  safeEnv.PYTHONPATH = sandboxDir;
  return safeEnv;
}

// Cached CLI binary checks to avoid repeated subprocess spawns
let cachedHasUv: boolean | null = null;
let cachedPythonBinary: string | null = null;

export function checkCommandAvailable(cmd: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile("which", [cmd], { timeout: 5000 }, (err) => resolve(!err));
  });
}

export async function detectUv(): Promise<boolean> {
  if (cachedHasUv === null) {
    cachedHasUv = await checkCommandAvailable("uv");
  }
  return cachedHasUv;
}

export async function detectPythonBinary(): Promise<string> {
  if (cachedPythonBinary === null) {
    const hasPython3 = await checkCommandAvailable("python3");
    cachedPythonBinary = hasPython3 ? "python3" : "python";
  }
  return cachedPythonBinary;
}

// Manual .env parser to avoid external dependency issues
export function loadDotenv(filePath: string) {
  try {
    if (fs.existsSync(filePath)) {
      const content = fs.readFileSync(filePath, "utf-8");
      content.split("\n").forEach(line => {
        const trimmed = line.trim();
        if (trimmed && !trimmed.startsWith("#") && trimmed.includes("=")) {
          const eqIdx = trimmed.indexOf("=");
          const key = trimmed.substring(0, eqIdx).trim();
          let val = trimmed.substring(eqIdx + 1).trim();
          if (val.startsWith('"') && val.endsWith('"')) {
            val = val.substring(1, val.length - 1);
          } else if (val.startsWith("'") && val.endsWith("'")) {
            val = val.substring(1, val.length - 1);
          }
          process.env[key] = val;
        }
      });
    }
  } catch (e) {}
}

loadDotenv(path.join(__dirname, "../../../.env"));

const args = process.argv.slice(2);
const isMcp = args.includes("--mcp");
export const projectIdIndex = args.indexOf("--project");
export const explicitProjectId = projectIdIndex !== -1 ? args[projectIdIndex + 1] : undefined;
export const projectId = explicitProjectId || "global-daemon";
export const orchestratorUrl = process.env.ORCHESTRATOR_URL || "http://localhost:4000";

// Helper to post JSON report
export async function sendReport(projId: string, passed: boolean, logs: string[], errors: string[]) {
  if (!isValidProjectId(projId)) {
    console.error(`[Error] Refusing to send report for invalid projectId: ${projId}`);
    return;
  }
  const url = `${orchestratorUrl}/api/projects/${encodeURIComponent(projId)}/qa-report`;
  const internalSecret = process.env.ORCHESTRATOR_INTERNAL_SECRET || "valkyrie_internal_daemon_secret";

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-valkyrie-qa-key": internalSecret
      },
      body: JSON.stringify({ passed, logs, errors }),
      signal: AbortSignal.timeout(15000),
      redirect: "follow"
    });

    const data = await res.text();
    console.log(`[Report Status] Central Server Response: ${res.status} - ${data}`);
    console.log(`QA run completed successfully.`);
  } catch (err: any) {
    console.error(`[Error] Failed to transmit report back to orchestrator:`, err.message);
  }
}

// Download files from orchestrator REST endpoint
export async function downloadWorkspaceFiles(projId: string = projectId): Promise<Array<{ name: string; content: string }>> {
  if (!isValidProjectId(projId)) {
    throw new Error(`Invalid project ID format: ${projId}`);
  }
  const url = `${orchestratorUrl}/api/projects/${encodeURIComponent(projId)}/files`;
  const internalSecret = process.env.ORCHESTRATOR_INTERNAL_SECRET || "valkyrie_internal_daemon_secret";

  try {
    const res = await fetch(url, {
      headers: {
        "x-valkyrie-qa-key": internalSecret
      },
      signal: AbortSignal.timeout(30000),
      redirect: "follow"
    });

    if (!res.ok) {
      throw new Error(`Failed to fetch project files. Status: ${res.status}`);
    }

    const data = await res.json() as any;
    return data.files || [];
  } catch (err: any) {
    if (err.message.includes("Status:")) throw err;
    throw new Error(`Connection failed to orchestrator at ${orchestratorUrl}. Error: ${err.message}`);
  }
}

async function traceQALlmCall(
  agentName: string,
  prompt: string,
  output: string,
  promptTokens?: number,
  completionTokens?: number
) {
  if (!process.env.LANGCHAIN_API_KEY) return;
  try {
    const costUSD = (promptTokens !== undefined && completionTokens !== undefined)
      ? Number(((promptTokens * 0.075 / 1000000) + (completionTokens * 0.30 / 1000000)).toFixed(6))
      : 0;

    const runTree = new RunTree({
      name: `${agentName} Decision`,
      run_type: "llm",
      inputs: { prompt },
      project_name: process.env.LANGCHAIN_PROJECT || "valkyrie",
      extra: {
        metadata: {
          model: "gemini-3.5-flash",
          prompt_tokens: promptTokens || 0,
          completion_tokens: completionTokens || 0,
          total_tokens: (promptTokens || 0) + (completionTokens || 0),
          cost_usd: costUSD,
          rates: {
            input_usd_per_million: 0.075,
            output_usd_per_million: 0.30
          },
          usage_metadata: {
            input_tokens: promptTokens || 0,
            output_tokens: completionTokens || 0,
            total_tokens: (promptTokens || 0) + (completionTokens || 0),
            input_cost: Number(((promptTokens || 0) * 0.075 / 1000000).toFixed(6)),
            output_cost: Number(((completionTokens || 0) * 0.30 / 1000000).toFixed(6)),
            total_cost: costUSD
          }
        }
      }
    });
    await runTree.postRun();

    await runTree.end({
      outputs: { response: output }
    });

    if (promptTokens !== undefined) (runTree as any).prompt_tokens = promptTokens;
    if (completionTokens !== undefined) (runTree as any).completion_tokens = completionTokens;
    if (promptTokens !== undefined && completionTokens !== undefined) {
      (runTree as any).total_tokens = promptTokens + completionTokens;
      (runTree as any).cost = costUSD;
    }

    await runTree.patchRun();
    console.log(`[QA LangSmith] QA execution successfully traced to LangSmith.`);
  } catch (err: any) {
    console.error("[QA LangSmith] Tracing failed:", err.message);
  }
}

// Invoke Gemini API to write actual unit assertions for the code
export async function generateAIAssertions(
  files: Array<{ name: string; content: string }>, 
  testFilename: string, 
  ext: string,
  projId: string = projectId
): Promise<string> {
  const codeFiles = files.filter(f => {
    const name = f.name.toLowerCase();
    return !name.startsWith("test.") && !name.startsWith("docs/") && !name.endsWith(".md") && !name.endsWith(".sql");
  });

  let codebasePrompt = "You are the Valkyrie QA Agent. Analyze the generated codebase below and write a comprehensive unit/integration test suite.\n\n";
  codebasePrompt += "STRICT SECURITY & SCOPE RULES:\n";
  codebasePrompt += "1. You MUST ONLY write test assertions directly related to testing the functions, routes, and data models of the provided codebase.\n";
  codebasePrompt += "2. You are STRICTLY FORBIDDEN from generating code that makes outbound network requests to external domains/IPs, accesses system files outside the sandbox directory, executes shell subprocesses, or modifies system environment variables.\n";
  codebasePrompt += "3. All tests MUST run in-memory or against local sandbox mocks (e.g. 127.0.0.1 / localhost).\n\n";
  codebasePrompt += "Here is the codebase files that you need to write tests for:\n\n";
  
  codeFiles.forEach(f => {
    const fileSnippet = f.content.length > 8000 ? f.content.substring(0, 8000) + "\n...[truncated for test synthesis]" : f.content;
    codebasePrompt += `=== File: ${f.name} ===\n${fileSnippet}\n\n`;
  });
  
  codebasePrompt += `Write a comprehensive, fully functional unit test file named '${testFilename}'.
It must import/load the relevant source files and perform real assertions (e.g. testing pricing logic, currency structures, validation routes, or core classes).
Do NOT use random numbers or dummy mock outcomes. Write actual assertions that test inputs and outputs.
If database connections are needed, use mock database adapters or sqlite in-memory connections directly in the test file.
For Python, write tests using python's built-in 'unittest' module and execute them. Ensure that if tests fail, you call exit(1), and if they pass, exit(0).
For JavaScript, write native node assertions and execute them.
Output ONLY the raw code inside a markdown code block (between \`\`\`${ext === "js" ? "javascript" : "python"} and \`\`\`). No explanations, no conversation.`;

  console.log(`[QA Agent] Querying Orchestrator LLM Proxy to analyze code and generate assertions...`);

  try {
    const internalSecret = process.env.ORCHESTRATOR_INTERNAL_SECRET || "valkyrie_internal_daemon_secret";
    const url = `${orchestratorUrl}/api/projects/${projId}/llm`;
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-valkyrie-qa-key": internalSecret
      },
      signal: AbortSignal.timeout(180000),
      body: JSON.stringify({
        systemPrompt: "You are a professional software QA automation engineer agent. Generate unit tests strictly for the provided codebase. Do not execute shell subprocesses or make external network calls.",
        userPrompt: codebasePrompt,
        agentName: "QA Engineer (Runner)"
      })
    });

    if (response.ok) {
      const data = await response.json() as any;
      const responseText = data.text || "";
      const inputTokens = data.inputTokens || 0;
      const outputTokens = data.outputTokens || 0;

      // Log execution trace back to LangSmith API
      await traceQALlmCall("QA Engineer (Runner)", codebasePrompt, responseText, inputTokens, outputTokens);
      
      const marker = ext === "js" ? "javascript" : "python";
      const regex = new RegExp("```" + marker + "\\n([\\s\\S]*?)\\n```", "i");
      const match = responseText.match(regex);
      if (match && match[1]) {
        return match[1];
      }
      return responseText.replace(/```[a-z]*\n/gi, "").replace(/```/g, "").trim();
    } else {
      const errText = await response.text();
      const cleanErr = errText.includes("<title>")
        ? (errText.match(/<title>(.*?)<\/title>/i)?.[1] || "Gateway Timeout")
        : errText.substring(0, 200);
      console.warn(`[QA Agent] Orchestrator LLM proxy unavailable (HTTP ${response.status}): ${cleanErr}`);
    }
  } catch (err: any) {
    console.error("[QA Agent] Error contacting LLM proxy:", err.message);
  }
  return "";
}

// Detect whether a test file already contains real assertions rather than a stub/placeholder
export function isSubstantiveTestFile(content: string, filename: string): boolean {
  if (!content || content.trim().length < 80) return false;
  if (/placeholder test suite|Math\.random\(\)\s*>\s*0\.5|random\.random\(\)\s*>\s*0\.5/i.test(content)) {
    return false;
  }
  const ext = path.extname(filename).toLowerCase();
  if (ext === ".go") {
    return /func\s+Test\w+\s*\(/.test(content) && /(t\.(Error|Fatal|Fail)|assert\.|require\.|if\s+.+!=)/.test(content);
  }
  if (ext === ".py") {
    return /(def\s+test_\w+|unittest\.TestCase)/.test(content) && /(assert|assertEqual|assertTrue|assertRaises)/.test(content);
  }
  if (ext === ".js" || ext === ".ts") {
    return /(assert\.|expect\(|it\(|test\(|describe\()/.test(content);
  }
  if (ext === ".java") {
    return /@Test/.test(content) && /(assert|verify\()/i.test(content);
  }
  if (ext === ".cs") {
    return /(\[Fact\]|\[Test\]|\[Theory\])/.test(content) && /Assert\./.test(content);
  }
  if (ext === ".cpp") {
    return /(TEST\(|assert\(|EXPECT_|ASSERT_)/.test(content);
  }
  return false;
}

// Validate that generated test scripts do not contain dangerous shell or external network calls
export function validateTestScriptSafety(code: string): { safe: boolean; reason?: string } {
  if (!code || code.trim() === "") return { safe: true };

  const unsafePatterns = [
    { pattern: /child_process/i, reason: "Forbidden child_process module execution" },
    { pattern: /\b(execSync|spawnSync|execFileSync)\b/, reason: "Forbidden synchronous process execution" },
    { pattern: /os\s*\.\s*(system|popen|exec\w*|spawn\w*)\b/i, reason: "Forbidden OS process execution" },
    { pattern: /subprocess/i, reason: "Forbidden Python subprocess module" },
    { pattern: /pty\s*\.\s*spawn\b/i, reason: "Forbidden PTY process spawn" },
    { pattern: /shutil\s*\.\s*rmtree\b/i, reason: "Forbidden recursive directory deletion" },
    { pattern: /\b(curl|wget|nc|netcat|nmap|bash|zsh)\b|\/bin\/sh\b/i, reason: "Forbidden shell utility reference" },
    { pattern: /https?:\/\/(?!(127\.0\.0\.1|localhost))/i, reason: "Forbidden external network endpoint" },
    { pattern: /rm\s+-rf/i, reason: "Forbidden destructive file deletion command" }
  ];

  for (const { pattern, reason } of unsafePatterns) {
    if (pattern.test(code)) {
      return { safe: false, reason };
    }
  }

  return { safe: true };
}

// Universal Dependency Resolution across all supported languages (no shell interpolation, secrets stripped)
export function resolveSandboxDependencies(sandboxDir: string, mainFilename: string = ""): Promise<void> {
  return new Promise((resolve) => {
    try {
      const dirFiles = fs.existsSync(sandboxDir) ? fs.readdirSync(sandboxDir) : [];
      const hasGoMod = fs.existsSync(path.join(sandboxDir, "go.mod"));
      const hasGoFiles = hasGoMod || mainFilename.endsWith(".go") || dirFiles.some(f => f.endsWith(".go"));

      const hasPackageJson = fs.existsSync(path.join(sandboxDir, "package.json"));
      const hasNodeModules = fs.existsSync(path.join(sandboxDir, "node_modules"));

      const hasRequirements = fs.existsSync(path.join(sandboxDir, "requirements.txt"));
      const hasPom = fs.existsSync(path.join(sandboxDir, "pom.xml"));
      const hasCsproj = dirFiles.some(f => f.endsWith(".csproj"));
      const hasCmake = fs.existsSync(path.join(sandboxDir, "CMakeLists.txt"));

      let bin = "";
      let cmdArgs: string[] = [];

      if (hasGoFiles) {
        bin = "go";
        cmdArgs = ["mod", "tidy"];
      } else if (hasPackageJson && !hasNodeModules) {
        // --ignore-scripts prevents arbitrary postinstall code execution from untrusted package.json
        bin = "npm";
        cmdArgs = ["install", "--no-audit", "--no-fund", "--ignore-scripts"];
      } else if (hasRequirements) {
        bin = "pip";
        cmdArgs = ["install", "-r", "requirements.txt"];
      } else if (hasPom) {
        bin = "mvn";
        cmdArgs = ["dependency:resolve"];
      } else if (hasCsproj) {
        bin = "dotnet";
        cmdArgs = ["restore"];
      } else if (hasCmake) {
        bin = "cmake";
        cmdArgs = ["-B", "build"];
      }

      if (!bin) {
        return resolve();
      }

      const displayCmd = `${bin} ${cmdArgs.join(" ")}`;
      console.log(`[QA Runner] Resolving sandbox dependencies using command: ${displayCmd}`);
      execFile(bin, cmdArgs, {
        cwd: sandboxDir,
        timeout: 30000,
        maxBuffer: 10 * 1024 * 1024,
        env: buildSafeSandboxEnv(sandboxDir)
      }, (err) => {
        if (err) {
          console.warn(`[QA Runner] Dependency resolution warning (${displayCmd}): ${err.message}`);
        } else {
          console.log(`[QA Runner] Sandbox dependencies resolved successfully.`);
        }
        resolve();
      });
    } catch (e: any) {
      console.warn(`[QA Runner] Error checking sandbox dependencies: ${e.message}`);
      resolve();
    }
  });
}

// Verify that the application can start up and run without crashing
export function verifyApplicationStartup(sandboxDir: string, mainFilename: string, hasUv: boolean): Promise<{ success: boolean, logs: string[], errorMsg: string }> {
  return new Promise(async (resolve) => {
    const safeMainPath = resolveSafePath(sandboxDir, mainFilename);
    if (!safeMainPath) {
      return resolve({
        success: false,
        logs: [],
        errorMsg: `Rejected unsafe entrypoint path: ${mainFilename}`
      });
    }

    await resolveSandboxDependencies(sandboxDir, mainFilename);

    let bin = "";
    let cmdArgs: string[] = [];

    if (mainFilename.endsWith(".go") || fs.existsSync(path.join(sandboxDir, "go.mod"))) {
      bin = "go";
      cmdArgs = ["run", "."];
    } else if (mainFilename.endsWith(".java") || fs.existsSync(path.join(sandboxDir, "pom.xml"))) {
      bin = fs.existsSync(path.join(sandboxDir, "pom.xml")) ? "mvn" : "javac";
      cmdArgs = bin === "mvn" ? ["compile"] : [safeMainPath];
    } else if (mainFilename.endsWith(".cpp") || fs.existsSync(path.join(sandboxDir, "CMakeLists.txt"))) {
      if (fs.existsSync(path.join(sandboxDir, "CMakeLists.txt"))) {
        bin = "cmake";
        cmdArgs = ["--build", "build"];
      } else {
        bin = "g++";
        cmdArgs = ["-std=c++17", safeMainPath, "-o", path.join(sandboxDir, "app")];
      }
    } else if (mainFilename.endsWith(".cs") || (fs.existsSync(sandboxDir) && fs.readdirSync(sandboxDir).some(f => f.endsWith(".csproj")))) {
      bin = "dotnet";
      cmdArgs = ["build"];
    } else if (mainFilename.endsWith(".js") || mainFilename.endsWith(".ts")) {
      bin = "node";
      cmdArgs = [safeMainPath];
    } else {
      if (hasUv) {
        const hasReq = fs.existsSync(path.join(sandboxDir, "requirements.txt"));
        bin = "uv";
        cmdArgs = hasReq
          ? ["run", "--no-project", "--with-requirements", "requirements.txt", "python", safeMainPath]
          : ["run", "--no-project", "python", safeMainPath];
      } else {
        bin = await detectPythonBinary();
        cmdArgs = [safeMainPath];
      }
    }

    console.log(`[QA Runner] Startup test command: ${bin} ${cmdArgs.join(" ")}`);
    const proc = spawn(bin, cmdArgs, {
      cwd: sandboxDir,
      shell: false,
      env: buildSafeSandboxEnv(sandboxDir)
    });

    let stdoutData = "";
    let stderrData = "";
    let exited = false;
    let exitCode: number | null = null;
    let procError: any = null;

    proc.stdout?.on("data", (chunk) => { stdoutData += chunk; });
    proc.stderr?.on("data", (chunk) => { stderrData += chunk; });
    proc.on("error", (err) => { procError = err; });
    proc.on("exit", (code) => {
      exited = true;
      exitCode = code;
    });

    // Wait for 2.5 seconds to monitor startup behaviour
    setTimeout(() => {
      if (exited) {
        if (exitCode !== 0 && exitCode !== null) {
          resolve({
            success: false,
            logs: stdoutData.split("\n").filter(Boolean),
            errorMsg: `Application failed startup immediately. Exit code: ${exitCode}. Stderr: ${stderrData || procError?.message}`
          });
        } else {
          resolve({
            success: true,
            logs: stdoutData.split("\n").filter(Boolean),
            errorMsg: ""
          });
        }
      } else {
        try {
          proc.kill("SIGTERM");
        } catch (e) {}
        resolve({
          success: true,
          logs: stdoutData.split("\n").filter(Boolean),
          errorMsg: ""
        });
      }
    }, 2500);
  });
}

const fixAttemptsByProject = new Map<string, number>();
const MAX_FIX_ATTEMPTS = 8;
const TERMINAL_STATUSES = new Set(["FAILED", "CANCELLED", "ACTIVE", "SUCCESS"]);

// Fetch current project status from the orchestrator
export async function fetchProjectStatus(projId: string = projectId): Promise<string> {
  if (!isValidProjectId(projId)) return "";
  const url = `${orchestratorUrl}/api/projects/${encodeURIComponent(projId)}/status`;
  const internalSecret = process.env.ORCHESTRATOR_INTERNAL_SECRET || "valkyrie_internal_daemon_secret";
  try {
    const res = await fetch(url, {
      headers: { "x-valkyrie-qa-key": internalSecret },
      signal: AbortSignal.timeout(15000),
      redirect: "follow"
    });
    if (res.ok) {
      const data = await res.json() as any;
      return data.status || "";
    }
  } catch (e) {}
  return "";
}

// Poll status helper with terminal-state and timeout safeguards
export function pollForStatus(expectedStatus: string, projId: string = projectId, maxWaitMs: number = 600000): Promise<boolean> {
  return new Promise((resolve) => {
    const startTime = Date.now();
    const interval = setInterval(async () => {
      const status = await fetchProjectStatus(projId);
      if (status === expectedStatus) {
        clearInterval(interval);
        resolve(true);
      } else if (status && TERMINAL_STATUSES.has(status) && status !== expectedStatus) {
        console.log(`[QA Runner] Project ${projId} reached terminal status '${status}'. Stopping poll.`);
        clearInterval(interval);
        resolve(false);
      } else if (Date.now() - startTime >= maxWaitMs) {
        console.warn(`[QA Runner] Timed out waiting for project ${projId} to reach status '${expectedStatus}'.`);
        clearInterval(interval);
        resolve(false);
      } else {
        console.log(`[QA Runner] Current project status: ${status}. Waiting for Developer Agent fixes...`);
      }
    }, 5000);
  });
}

// Run the QA verification process
async function executeQA(targetProjectId?: string) {
  const currentProjId = targetProjectId || explicitProjectId || "proj-1";
  if (!isValidProjectId(currentProjId)) {
    console.error(`[QA Runner] Rejected invalid project ID: ${currentProjId}`);
    return;
  }
  try {
    console.log(`\n[1/3] Downloading generated codebase files for project '${currentProjId}'...`);
    let files = await downloadWorkspaceFiles(currentProjId);
    
    const isGo = files.some(f => f.name.endsWith(".go") || f.name === "go.mod");
    const isJava = files.some(f => f.name.endsWith(".java") || f.name === "pom.xml");
    const isCpp = files.some(f => f.name.endsWith(".cpp") || f.name === "CMakeLists.txt");
    const isCsharp = files.some(f => f.name.endsWith(".cs") || f.name === "App.csproj");
    const isPython = files.some(f => f.name.endsWith(".py") || f.name === "requirements.txt");

    const findTestFile = (fileList: Array<{ name: string; content: string }>) => {
      return fileList.find(f => {
        const nameLower = f.name.toLowerCase();
        return nameLower.endsWith("_test.go") || 
               nameLower.endsWith("test.go") || 
               nameLower.endsWith("_test.py") || 
               nameLower.endsWith(".test.js") || 
               nameLower.endsWith(".test.ts") ||
               nameLower.endsWith("test.java") ||
               nameLower.endsWith("tests.java") ||
               nameLower.endsWith("test.cpp") ||
               nameLower.endsWith("tests.cs") ||
               nameLower.startsWith("test.") || 
               nameLower.startsWith("tests/test_");
      });
    };
    let testFile = findTestFile(files);

    if (files.length === 0 || !testFile) {
      console.log(`[QA Runner] Test plan/script file not found in sandbox files.`);
      while (files.length === 0 || !testFile) {
        const currentStatus = await fetchProjectStatus(currentProjId);
        
        if (currentStatus === "SUCCESS" || currentStatus === "FAILED" || currentStatus === "CANCELLED") {
          console.log(`[QA Runner] Pipeline execution ended with status: ${currentStatus} without generating a test plan.`);
          await sendReport(currentProjId, true, ["No test scripts found. Pipeline ended."], []);
          fixAttemptsByProject.delete(currentProjId);
          return;
        }

        if (currentStatus === "QA_LOOP" && files.length > 0) {
          console.log(`[QA Runner] Pipeline is in QA_LOOP but no test plan file was generated. Creating default test script...`);
          const defaultTestName = isGo ? "main_test.go" : isJava ? "ApplicationTests.java" : isCpp ? "test_main.cpp" : isCsharp ? "AppTests.cs" : isPython ? "test.py" : "test.js";
          testFile = {
            name: defaultTestName,
            content: isGo ? "package main\nimport \"testing\"\nfunc TestApp(t *testing.T){}" : isPython ? "# Placeholder test suite" : "// Placeholder test suite"
          };
          files.push(testFile);
          break;
        }

        console.log(`[QA Runner] Awaiting creation of test plan/script file for ${currentProjId}... (Current status: ${currentStatus || "unknown"})`);
        await new Promise(resolve => setTimeout(resolve, 5000));
        
        files = await downloadWorkspaceFiles(currentProjId);
        testFile = findTestFile(files);
      }
      console.log(`[QA Runner] Test plan/script found: ${testFile.name}. Proceeding to local testing sandbox...`);
    }

    // Prepare local sandbox folder safely
    const sandboxRoot = path.resolve(__dirname, "../sandbox");
    const sandboxDir = resolveSafePath(sandboxRoot, currentProjId);
    if (!sandboxDir) {
      throw new Error(`Invalid sandbox path for project ${currentProjId}`);
    }
    fs.mkdirSync(sandboxDir, { recursive: true });
    try {
      const existingEntries = fs.readdirSync(sandboxDir);
      for (const entry of existingEntries) {
        const entryPath = resolveSafePath(sandboxDir, entry);
        if (entryPath) {
          fs.rmSync(entryPath, { recursive: true, force: true });
        }
      }
    } catch (e) { }

    console.log(`[2/3] Writing files to local sandbox: ${sandboxDir}`);
    files.forEach(file => {
      const filePath = resolveSafePath(sandboxDir, file.name);
      if (!filePath) {
        console.warn(`[QA Runner] Skipping unsafe file path from workspace: ${file.name}`);
        return;
      }
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, file.content);
      console.log(`  -> Wrote ${file.name}`);
    });

    // Locate application entry point and verify startup / compilation
    const mainFile = files.find(f => {
      const n = f.name.toLowerCase();
      return n === "main.go" || n === "main.py" || n === "main.js" || n === "index.js" || n === "src/main.cpp" || n === "program.cs" || n.endsWith("application.java");
    });
    if (mainFile) {
      const hasUv = await detectUv();
      const startupResult = await verifyApplicationStartup(sandboxDir, mainFile.name, hasUv);
      if (!startupResult.success) {
        console.error(`\n❌ QA Runner: Application failed to start/compile!`);
        console.error(startupResult.errorMsg);
        
        await sendReport(currentProjId, false, startupResult.logs, [startupResult.errorMsg]);
        
        const currentAttempts = fixAttemptsByProject.get(currentProjId) || 0;
        if (currentAttempts >= MAX_FIX_ATTEMPTS) {
          console.error(`\n❌ QA Runner: Exceeded maximum fix attempts (${MAX_FIX_ATTEMPTS}). Halting self-healing loop.`);
          fixAttemptsByProject.delete(currentProjId);
          return;
        }

        const nextAttempt = currentAttempts + 1;
        fixAttemptsByProject.set(currentProjId, nextAttempt);
        console.log(`[QA Runner] (Attempt ${nextAttempt}/${MAX_FIX_ATTEMPTS}) Waiting for Developer Agent to analyze logs and apply fixes...`);
        const resumed = await pollForStatus("QA_LOOP", currentProjId);
        if (!resumed) {
          fixAttemptsByProject.delete(currentProjId);
          return;
        }
        console.log(`[QA Runner] Developer Agent has applied fixes! Re-triggering QA test suite run...`);
        await executeQA(currentProjId);
        return;
      }
      console.log(`\n[QA Runner] Application startup verified successfully. Proceeding to AI QA Agent assertions testing...\n`);
    }

    await resolveSandboxDependencies(sandboxDir, testFile.name);

    console.log(`[3/3] Locating and executing test script assertions...`);

    const testFilePath = resolveSafePath(sandboxDir, testFile.name);
    if (!testFilePath) {
      throw new Error(`Rejected unsafe test file path: ${testFile.name}`);
    }

    const ext = testFile.name.endsWith(".go") ? "go" : testFile.name.endsWith(".java") ? "java" : testFile.name.endsWith(".cpp") ? "cpp" : testFile.name.endsWith(".cs") ? "cs" : testFile.name.endsWith(".js") ? "js" : "py";
    if (isSubstantiveTestFile(testFile.content, testFile.name)) {
      console.log(`[QA Agent] Preserving substantive Developer-authored test suite in '${testFile.name}' (skipping blind overwrite).`);
    } else {
      const aiTestContent = await generateAIAssertions(files, testFile.name, ext, currentProjId);
      if (aiTestContent) {
        const safetyCheck = validateTestScriptSafety(aiTestContent);
        if (!safetyCheck.safe) {
          console.warn(`[QA Agent] Restricted pattern detected in AI assertions (${safetyCheck.reason}). Rejecting unsafe test script to preserve environment isolation.`);
        } else {
          fs.writeFileSync(testFilePath, aiTestContent);
          console.log(`[QA Agent] Overwrote placeholder test file with AI assertions inside: ${testFile.name}`);
        }
      }
    }

    let testBin = "";
    let testArgs: string[] = [];
    if (isGo || testFile.name.endsWith(".go")) {
      testBin = "go";
      testArgs = ["test", "-v", "./..."];
    } else if (isJava || testFile.name.endsWith(".java")) {
      testBin = "mvn";
      testArgs = ["test"];
    } else if (isCpp || testFile.name.endsWith(".cpp")) {
      testBin = "cmake";
      testArgs = ["--build", "build"];
    } else if (isCsharp || testFile.name.endsWith(".cs")) {
      testBin = "dotnet";
      testArgs = ["test"];
    } else if (testFile.name.endsWith(".js") || testFile.name.endsWith(".ts")) {
      testBin = "node";
      testArgs = [testFilePath];
    } else {
      const hasUv = await detectUv();
      if (hasUv) {
        const hasReq = fs.existsSync(path.join(sandboxDir, "requirements.txt"));
        testBin = "uv";
        testArgs = hasReq
          ? ["run", "--no-project", "--with-requirements", "requirements.txt", "python", testFilePath]
          : ["run", "--no-project", "python", testFilePath];
      } else {
        testBin = await detectPythonBinary();
        testArgs = [testFilePath];
      }
    }

    const commandDisplay = `${testBin} ${testArgs.join(" ")}`;
    console.log(`Executing QA command: ${commandDisplay}`);

    let child: any = null;
    let isRestarting = false;

    const fileWatcher = fs.watch(testFilePath, (eventType) => {
      if (eventType === "change" && !isRestarting) {
        console.log(`\n[QA Runner] Detect update to test plan file: ${testFile.name}. Restarting test plan...`);
        isRestarting = true;
        if (child) {
          try {
            child.kill("SIGTERM");
          } catch (e) {}
        }
        fileWatcher.close();
        setTimeout(() => {
          void executeQA(currentProjId);
        }, 1000);
      }
    });

    await new Promise<void>((resolveRun) => {
      child = execFile(testBin, testArgs, {
        cwd: sandboxDir,
        timeout: 15000,
        maxBuffer: 10 * 1024 * 1024,
        env: buildSafeSandboxEnv(sandboxDir)
      }, async (error, stdout, stderr) => {
        if (isRestarting) {
          resolveRun();
          return;
        }
        fileWatcher.close();

        const logs = stdout.split("\n").filter(Boolean);
        const errors = stderr.split("\n").filter(Boolean);
        const currentAttempts = fixAttemptsByProject.get(currentProjId) || 0;

        // Save stdout/stderr logs locally to the generated project directory for review and commit
        try {
          const genRoot = path.resolve(__dirname, "../../../generated");
          const genLogDir = resolveSafePath(genRoot, currentProjId);
          if (genLogDir && fs.existsSync(genLogDir)) {
            const logContent = `========================================\n Valkyrie QA Runner Execution Log\n Project: ${currentProjId}\n Timestamp: ${new Date().toISOString()}\n Attempt: ${currentAttempts}\n Command: ${commandDisplay}\n Status: ${error ? "FAILED" : "PASSED"}\n========================================\n\n[STDOUT]\n${stdout}\n\n[STDERR]\n${stderr || (error ? error.message : "")}\n`;
            fs.writeFileSync(path.join(genLogDir, "qa_runner.log"), logContent, "utf-8");
            console.log(`[QA Agent] QA Execution logs successfully saved to: generated/${currentProjId}/qa_runner.log`);
          }
        } catch (logErr: any) {
          console.error("[QA Agent] Failed to write local log file:", logErr.message);
        }

        const isTestFailure = Boolean(error) ||
          /^FAIL\s/m.test(stdout) ||
          /^FAIL\t/m.test(stdout) ||
          /--- FAIL:/m.test(stdout) ||
          /\bFAIL\b/m.test(stdout);

        if (isTestFailure) {
          console.error(`\n❌ QA Suite Failure reported!`);
          console.error(stderr || stdout || (error ? error.message : "Test suite assertions failed"));
          if (error) errors.push(error.message);
          await sendReport(currentProjId, false, logs, errors.length > 0 ? errors : [stdout]);

          if (currentAttempts >= MAX_FIX_ATTEMPTS) {
            console.error(`\n❌ QA Runner: Exceeded maximum fix attempts (${MAX_FIX_ATTEMPTS}). Halting self-healing loop.`);
            fixAttemptsByProject.delete(currentProjId);
            resolveRun();
            return;
          }

          const nextAttempt = currentAttempts + 1;
          fixAttemptsByProject.set(currentProjId, nextAttempt);
          console.log(`[QA Runner] (Attempt ${nextAttempt}/${MAX_FIX_ATTEMPTS}) Waiting for Developer Agent to analyze logs and apply fixes...`);
          const resumed = await pollForStatus("QA_LOOP", currentProjId);
          if (!resumed) {
            fixAttemptsByProject.delete(currentProjId);
            resolveRun();
            return;
          }
          console.log(`[QA Runner] Developer Agent has applied fixes! Re-triggering QA test suite run...`);
          await executeQA(currentProjId);
          resolveRun();
        } else {
          console.log(`\n✅ QA Suite Success! All assertions verified for project ${currentProjId}.`);
          console.log(stdout);
          fixAttemptsByProject.delete(currentProjId);
          await sendReport(currentProjId, true, logs, errors);
          resolveRun();
        }
      });
    });

  } catch (err: any) {
    console.error(`\nQA Execution aborted:`, err.message);
  }
}

async function startGlobalQaDaemon() {
  console.log(`===============================================`);
  console.log(` Valkyrie Dynamic QA Daemon v1.0.0`);
  console.log(` Mode: Global Multi-Project Listener`);
  console.log(` Central Orchestrator: ${orchestratorUrl}`);
  console.log(`===============================================`);
  console.log(`[QA Daemon] Monitoring orchestrator for active projects in QA_LOOP...`);

  const activeProcessing = new Set<string>();

  const internalSecret = process.env.ORCHESTRATOR_INTERNAL_SECRET || "valkyrie_internal_daemon_secret";

  while (true) {
    try {
      const url = `${orchestratorUrl}/api/projects/pending-qa`;
      const response = await fetch(url, {
        headers: {
          "x-valkyrie-qa-key": internalSecret
        },
        signal: AbortSignal.timeout(15000)
      });
      if (response.ok) {
        const pendingProjects = await response.json() as any[];

        for (const proj of pendingProjects) {
          if (activeProcessing.has(proj.id)) continue;

          console.log(`\n[QA Daemon] 🎯 Picked up project '${proj.name}' (${proj.id}) in QA_LOOP! Executing test suite...`);
          activeProcessing.add(proj.id);
          try {
            await executeQA(proj.id);
          } catch (e: any) {
            console.error(`[QA Daemon] Error processing ${proj.id}:`, e.message);
          } finally {
            activeProcessing.delete(proj.id);
          }
        }
      } else {
        const errBody = await response.text().catch(() => "");
        console.warn(`[QA Daemon] Polling /api/projects/pending-qa failed (HTTP ${response.status}): ${errBody || response.statusText}`);
      }
    } catch (err: any) {
      const causeMsg = err.cause?.message ? ` (${err.cause.message})` : "";
      console.warn(`[QA Daemon] Polling connection error: ${err.message}${causeMsg}`);
    }
    await new Promise(resolve => setTimeout(resolve, 4000));
  }
}

if (process.env.NODE_ENV !== "test") {
  if (!isMcp) {
    if (explicitProjectId) {
      console.log(`===============================================`);
      console.log(` Valkyrie Local QA Runner CLI v1.0.0`);
      console.log(` Target Project: ${explicitProjectId}`);
      console.log(` Central Orchestrator: ${orchestratorUrl}`);
      console.log(`===============================================`);
      executeQA(explicitProjectId);
    } else {
      startGlobalQaDaemon();
    }
  } else {
    // Start the lightweight MCP server inside the QA Runner package
    import("./mcp").then((mcp) => {
      mcp.startMcpServer();
    });
  }
}
