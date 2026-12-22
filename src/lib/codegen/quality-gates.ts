import path from "path";

export interface QualityFinding {
  category: "stub" | "import" | "manifest" | "env";
  severity: "high" | "medium";
  file: string;
  line?: number;
  message: string;
}

export interface RequirementTraceability {
  totalRequirements: number;
  coveredInContract: number;
  coveredInCode: number;
  coveredInTests: number;
  coveragePct: number;
  missingIds: string[];
}

export interface QualityGatesReport {
  status: "pass" | "warn" | "fail";
  stubCount: number;
  importIssueCount: number;
  manifestIssueCount: number;
  undocumentedEnvVars: string[];
  findings: QualityFinding[];
  traceability: RequirementTraceability;
}

const CODE_EXTS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".go", ".py", ".java", ".cs", ".cpp", ".c", ".h", ".hpp", ".rs",
]);

const STUB_PATTERNS: Array<{ regex: RegExp; label: string }> = [
  { regex: /\/\/\s*TODO\b|\/\*\s*TODO\b|#\s*TODO\b/i, label: "Unfinished TODO comment" },
  { regex: /\/\/\s*FIXME\b|#\s*FIXME\b/i, label: "Unresolved FIXME comment" },
  { regex: /throw\s+new\s+Error\s*\(\s*["'][^"']*not\s+implemented/i, label: "Not-implemented Error stub" },
  { regex: /raise\s+NotImplementedError\b/, label: "Python NotImplementedError stub" },
  { regex: /panic\s*\(\s*["'][^"']*not\s+implemented/i, label: "Go not-implemented panic stub" },
  { regex: /^\s*pass\s*#\s*(?:todo|implement|stub)/i, label: "Python pass placeholder stub" },
  { regex: /throw\s+new\s+UnsupportedOperationException\s*\(/, label: "Java UnsupportedOperationException stub" },
  { regex: /throw\s+new\s+NotImplementedException\s*\(/, label: "C# NotImplementedException stub" },
];

const NODE_BUILTINS = new Set([
  "assert", "buffer", "child_process", "cluster", "crypto", "dgram", "dns", "events", "fs",
  "http", "http2", "https", "inspector", "module", "net", "os", "path", "perf_hooks",
  "process", "querystring", "readline", "stream", "string_decoder", "timers", "tls", "tty",
  "url", "util", "v8", "vm", "worker_threads", "zlib", "test", "node:test", "node:assert",
]);

const PYTHON_STDLIB = new Set([
  "abc", "argparse", "asyncio", "base64", "collections", "contextlib", "copy", "csv",
  "dataclasses", "datetime", "decimal", "enum", "functools", "hashlib", "hmac", "http",
  "importlib", "inspect", "io", "itertools", "json", "logging", "math", "os", "pathlib",
  "pickle", "random", "re", "secrets", "shutil", "signal", "socket", "sqlite3", "ssl",
  "statistics", "string", "subprocess", "sys", "tempfile", "threading", "time", "typing",
  "unittest", "urllib", "uuid", "warnings", "weakref", "xml", "zipfile", "__future__",
]);

/**
 * 1. Zero-cost Stub & TODO Detector.
 */
export function scanStubsAndTodos(
  files: Array<{ path: string; content: string }>
): QualityFinding[] {
  const findings: QualityFinding[] = [];
  for (const f of files) {
    if (f.path.startsWith("docs/")) continue;
    const ext = path.posix.extname(f.path).toLowerCase();
    if (!CODE_EXTS.has(ext)) continue;

    const lines = f.content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      for (const { regex, label } of STUB_PATTERNS) {
        if (regex.test(line)) {
          findings.push({
            category: "stub",
            severity: "medium",
            file: f.path,
            line: i + 1,
            message: `${label}: "${line.trim().slice(0, 80)}"`,
          });
          break;
        }
      }
    }
  }
  return findings;
}

/**
 * 2. Cross-File Relative Import & Third-Party Manifest Validator.
 */
export function validateImportsAndManifests(
  files: Array<{ path: string; content: string }>,
  language: string
): QualityFinding[] {
  const findings: QualityFinding[] = [];
  const fileSet = new Set(files.map((f) => f.path));
  const lang = language.toLowerCase();

  // TypeScript / JavaScript check
  if (lang === "typescript" || lang === "javascript" || fileSet.has("package.json")) {
    const pkgFile = files.find((f) => f.path === "package.json");
    const declaredDeps = new Set<string>();
    if (pkgFile) {
      try {
        const pkg = JSON.parse(pkgFile.content);
        for (const k of Object.keys(pkg.dependencies || {})) declaredDeps.add(k);
        for (const k of Object.keys(pkg.devDependencies || {})) declaredDeps.add(k);
        for (const k of Object.keys(pkg.peerDependencies || {})) declaredDeps.add(k);
      } catch {
        findings.push({
          category: "manifest",
          severity: "high",
          file: "package.json",
          message: "package.json contains invalid JSON syntax.",
        });
      }
    }

    const importRegex = /(?:import\s+(?:[\s\S]*?\s+from\s+)?|require\s*\(\s*)["']([^"']+)["']/g;
    for (const f of files) {
      const ext = path.posix.extname(f.path).toLowerCase();
      if (![".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"].includes(ext)) continue;

      let match: RegExpExecArray | null;
      importRegex.lastIndex = 0;
      while ((match = importRegex.exec(f.content)) !== null) {
        const spec = match[1];
        if (!spec) continue;

        if (spec.startsWith(".")) {
          const dir = path.posix.dirname(f.path);
          const resolved = path.posix.normalize(path.posix.join(dir, spec)).replace(/\.js$/, "");
          const candidates = [
            resolved,
            `${resolved}.ts`,
            `${resolved}.tsx`,
            `${resolved}.js`,
            `${resolved}.jsx`,
            `${resolved}/index.ts`,
            `${resolved}/index.tsx`,
            `${resolved}/index.js`,
          ];
          if (!candidates.some((c) => fileSet.has(c))) {
            findings.push({
              category: "import",
              severity: "high",
              file: f.path,
              message: `Relative import '${spec}' does not resolve to any generated workspace file.`,
            });
          }
        } else if (!spec.startsWith("node:") && !spec.startsWith("@/")) {
          const rootPkg = spec.startsWith("@")
            ? spec.split("/").slice(0, 2).join("/")
            : spec.split("/")[0];
          if (pkgFile && !NODE_BUILTINS.has(rootPkg) && !declaredDeps.has(rootPkg)) {
            findings.push({
              category: "manifest",
              severity: "high",
              file: f.path,
              message: `Package '${rootPkg}' is imported but missing from package.json dependencies.`,
            });
          }
        }
      }
    }
  }

  // Python manifest check
  if (lang === "python" || fileSet.has("requirements.txt")) {
    const reqFile = files.find((f) => f.path === "requirements.txt");
    const declaredReqs = new Set<string>();
    if (reqFile) {
      for (const rawLine of reqFile.content.split(/\r?\n/)) {
        const line = rawLine.trim().split("#")[0].trim();
        if (!line) continue;
        const pkgName = line.split(/[=<>!~\[\s]/)[0].trim().toLowerCase().replace(/-/g, "_");
        if (pkgName) declaredReqs.add(pkgName);
      }
    }
    const localRoots = new Set<string>();
    for (const f of files) {
      const top = f.path.split("/")[0].replace(/\.py$/, "");
      if (top) localRoots.add(top);
    }

    const pyImportRegex = /^(?:from\s+([a-zA-Z0-9_]+)|import\s+([a-zA-Z0-9_]+))/gm;
    for (const f of files) {
      if (!f.path.endsWith(".py")) continue;
      let match: RegExpExecArray | null;
      pyImportRegex.lastIndex = 0;
      while ((match = pyImportRegex.exec(f.content)) !== null) {
        const mod = (match[1] || match[2] || "").trim();
        const modNorm = mod.toLowerCase();
        if (!mod || PYTHON_STDLIB.has(modNorm) || localRoots.has(mod)) continue;
        if (reqFile && !declaredReqs.has(modNorm)) {
          // Common alias allowances (e.g. jwt -> pyjwt, yaml -> pyyaml, dotenv -> python_dotenv)
          const aliases: Record<string, string[]> = {
            jwt: ["pyjwt", "python_jose"],
            jose: ["python_jose"],
            yaml: ["pyyaml"],
            dotenv: ["python_dotenv"],
            bs4: ["beautifulsoup4"],
            pil: ["pillow"],
            sklearn: ["scikit_learn"],
            cv2: ["opencv_python"],
          };
          const mapped = aliases[modNorm] || [];
          if (!mapped.some((a) => declaredReqs.has(a))) {
            findings.push({
              category: "manifest",
              severity: "medium",
              file: f.path,
              message: `Python module '${mod}' is imported but not declared in requirements.txt.`,
            });
          }
        }
      }
    }
  }

  // Go module check
  if (lang === "go" || fileSet.has("go.mod")) {
    const goMod = files.find((f) => f.path === "go.mod");
    if (goMod) {
      const moduleMatch = goMod.content.match(/^module\s+(\S+)/m);
      const moduleName = moduleMatch?.[1] || "";
      const requiredMods = new Set<string>();
      for (const line of goMod.content.split(/\r?\n/)) {
        const m = line.trim().match(/^(?:require\s+)?([a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\/\S+)\s+v/);
        if (m?.[1]) requiredMods.add(m[1]);
      }

      const goImportRegex = /"([a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\/[^"]+)"/g;
      for (const f of files) {
        if (!f.path.endsWith(".go")) continue;
        let match: RegExpExecArray | null;
        goImportRegex.lastIndex = 0;
        while ((match = goImportRegex.exec(f.content)) !== null) {
          const imp = match[1];
          if (moduleName && (imp === moduleName || imp.startsWith(`${moduleName}/`))) continue;
          const covered = Array.from(requiredMods).some((r) => imp === r || imp.startsWith(`${r}/`));
          if (!covered) {
            findings.push({
              category: "manifest",
              severity: "medium",
              file: f.path,
              message: `External Go import '${imp}' is not declared in go.mod require entries.`,
            });
          }
        }
      }
    }
  }

  return findings;
}

/**
 * 3. Environment Variable Completeness Audit.
 */
export function auditEnvVars(files: Array<{ path: string; content: string }>): {
  detectedVars: string[];
  undocumentedVars: string[];
  findings: QualityFinding[];
} {
  const detected = new Set<string>();
  const ignored = new Set(["NODE_ENV", "PORT", "PATH", "HOME", "CI", "PWD", "TZ"]);

  const patterns = [
    /process\.env\.([A-Z][A-Z0-9_]{2,})/g,
    /process\.env\[["']([A-Z][A-Z0-9_]{2,})["']\]/g,
    /os\.Getenv\(\s*["']([A-Z][A-Z0-9_]{2,})["']\s*\)/g,
    /os\.(?:getenv|environ\.get)\(\s*["']([A-Z][A-Z0-9_]{2,})["']/g,
    /os\.environ\[["']([A-Z][A-Z0-9_]{2,})["']\]/g,
    /System\.getenv\(\s*["']([A-Z][A-Z0-9_]{2,})["']\s*\)/g,
    /Environment\.GetEnvironmentVariable\(\s*["']([A-Z][A-Z0-9_]{2,})["']\s*\)/g,
  ];

  for (const f of files) {
    if (f.path.startsWith("docs/")) continue;
    const ext = path.posix.extname(f.path).toLowerCase();
    if (!CODE_EXTS.has(ext)) continue;

    for (const pat of patterns) {
      pat.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = pat.exec(f.content)) !== null) {
        const varName = match[1];
        if (varName && !ignored.has(varName)) {
          detected.add(varName);
        }
      }
    }
  }

  const envDocContent = [
    files.find((f) => f.path === ".env.example")?.content || "",
    files.find((f) => f.path.toLowerCase() === "readme.md")?.content || "",
  ].join("\n");

  const detectedVars = Array.from(detected).sort();
  const undocumentedVars = detectedVars.filter((v) => !envDocContent.includes(v));

  const findings: QualityFinding[] = undocumentedVars.map((v) => ({
    category: "env",
    severity: "medium",
    file: ".env.example",
    message: `Environment variable '${v}' is referenced in code but missing from .env.example / README.md.`,
  }));

  return { detectedVars, undocumentedVars, findings };
}

/**
 * 4. End-to-End Requirement Traceability (PRD FR/SEC IDs -> Contract -> Code -> Tests).
 */
export function computeRequirementTraceability(
  files: Array<{ path: string; content: string }>
): RequirementTraceability {
  const prd = files.find((f) => f.path === "docs/prd.md")?.content || "";
  const idMatches = prd.match(/\b(?:FR|SEC)-\d{2,4}\b/g) || [];
  const uniqueIds = Array.from(new Set(idMatches)).sort();

  if (uniqueIds.length === 0) {
    return {
      totalRequirements: 0,
      coveredInContract: 0,
      coveredInCode: 0,
      coveredInTests: 0,
      coveragePct: 100,
      missingIds: [],
    };
  }

  const contractText = files.find((f) => f.path === "docs/contract.json")?.content || "";
  const archText = files.find((f) => f.path === "docs/architecture.md")?.content || "";
  const codeText = files
    .filter((f) => !f.path.startsWith("docs/") && !f.path.toLowerCase().includes("test"))
    .map((f) => f.content)
    .join("\n");
  const testText = files
    .filter((f) => f.path.toLowerCase().includes("test") || f.path.toLowerCase().includes("spec"))
    .map((f) => f.content)
    .join("\n");

  let coveredInContract = 0;
  let coveredInCode = 0;
  let coveredInTests = 0;
  const missingIds: string[] = [];

  for (const id of uniqueIds) {
    const inContract = contractText.includes(id) || archText.includes(id);
    const inCode = codeText.includes(id);
    const inTest = testText.includes(id);
    if (inContract) coveredInContract++;
    if (inCode) coveredInCode++;
    if (inTest) coveredInTests++;
    if (!inContract && !inCode && !inTest) {
      missingIds.push(id);
    }
  }

  const coveredAny = uniqueIds.length - missingIds.length;
  const coveragePct = Math.round((coveredAny / uniqueIds.length) * 100);

  return {
    totalRequirements: uniqueIds.length,
    coveredInContract,
    coveredInCode,
    coveredInTests,
    coveragePct,
    missingIds,
  };
}

/**
 * Runs all zero-cost deterministic static quality gates in memory.
 */
export function runAllQualityGates(
  files: Array<{ path: string; content: string }>,
  language: string
): QualityGatesReport {
  const stubFindings = scanStubsAndTodos(files);
  const importManifestFindings = validateImportsAndManifests(files, language);
  const envAudit = auditEnvVars(files);
  const traceability = computeRequirementTraceability(files);

  const importIssueCount = importManifestFindings.filter((f) => f.category === "import").length;
  const manifestIssueCount = importManifestFindings.filter((f) => f.category === "manifest").length;

  const findings = [...stubFindings, ...importManifestFindings, ...envAudit.findings].slice(0, 60);
  const highCount = findings.filter((f) => f.severity === "high").length;

  let status: "pass" | "warn" | "fail" = "pass";
  if (highCount > 0) status = "fail";
  else if (findings.length > 0) status = "warn";

  return {
    status,
    stubCount: stubFindings.length,
    importIssueCount,
    manifestIssueCount,
    undocumentedEnvVars: envAudit.undocumentedVars,
    findings,
    traceability,
  };
}
