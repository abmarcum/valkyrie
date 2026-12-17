import fs from "fs";
import path from "path";
import { extractJsonBlock, isValidFilePath, resolveSafePath } from "./pathSafety";

export type FileRole =
  | "config"
  | "types"
  | "schema"
  | "service"
  | "handler"
  | "ui"
  | "test"
  | "infra";

export interface ContractFileSpec {
  path: string;
  description: string;
  role: FileRole;
  dependsOn: string[];
  exports: string[];
  tokens?: number;
  costUSD?: number;
}

export interface VerificationCommands {
  build?: string[];
  lint?: string[];
  test?: string[];
}

export interface ArchitectureContract {
  moduleName: string;
  language: string;
  dependencies: string[];
  verificationCommands: VerificationCommands;
  sharedContracts: string;
  files: ContractFileSpec[];
}

const FOUNDATIONAL_FILES = new Set([
  "go.mod",
  "package.json",
  "tsconfig.json",
  "requirements.txt",
  "pyproject.toml",
  "pom.xml",
  "cmakelists.txt",
  "app.csproj"
]);

export function inferFileRole(filePath: string): FileRole {
  const lower = filePath.toLowerCase();
  const base = path.basename(lower);
  if (FOUNDATIONAL_FILES.has(base) || base.endsWith(".csproj") || lower.endsWith(".json") || lower.endsWith(".toml") || lower.endsWith(".mod")) {
    return "config";
  }
  if (
    lower.includes("test") ||
    lower.endsWith("_test.go") ||
    lower.endsWith(".spec.ts") ||
    lower.endsWith(".test.ts") ||
    lower.endsWith(".test.js")
  ) {
    return "test";
  }
  if (lower.includes("schema") || lower.includes("migration") || lower.endsWith(".sql") || lower.includes("prisma")) {
    return "schema";
  }
  if (lower.includes("type") || lower.includes("model") || lower.includes("interface") || lower.includes("dto") || lower.includes("entity")) {
    return "types";
  }
  if (lower.includes("handler") || lower.includes("controller") || lower.includes("route") || lower.includes("server") || base === "main.go" || base === "main.py" || base === "index.ts" || base === "program.cs") {
    return "handler";
  }
  if (lower.endsWith(".tsx") || lower.endsWith(".jsx") || lower.endsWith(".css") || lower.endsWith(".html")) {
    return "ui";
  }
  if (base === "dockerfile" || lower.includes("terraform") || lower.includes("k8s") || lower.includes("docker-compose")) {
    return "infra";
  }
  return "service";
}

export function getDefaultVerificationCommands(language: string): VerificationCommands {
  switch (language.toLowerCase()) {
    case "go":
      return {
        build: ["go", "build", "./..."],
        lint: ["go", "vet", "./..."],
        test: ["go", "test", "-v", "./..."]
      };
    case "typescript":
      return {
        build: ["npx", "tsc", "--noEmit"],
        test: ["npm", "test"]
      };
    case "python":
      return {
        build: ["python3", "-m", "compileall", "-q", "."],
        test: ["python3", "-m", "unittest", "discover", "-v"]
      };
    case "java":
      return {
        build: ["mvn", "compile"],
        test: ["mvn", "test"]
      };
    case "cpp":
      return {
        build: ["cmake", "--build", "build"],
        test: ["ctest", "--test-dir", "build", "--output-on-failure"]
      };
    case "csharp":
      return {
        build: ["dotnet", "build"],
        test: ["dotnet", "test"]
      };
    default:
      return {};
  }
}

export function getDefaultContractFiles(language: string): ContractFileSpec[] {
  const defaultsByLang: Record<string, ContractFileSpec[]> = {
    go: [
      { path: "go.mod", description: "Go module definition and dependencies", role: "config", dependsOn: [], exports: [] },
      { path: "pkg/models/models.go", description: "Domain structs and request/response DTOs", role: "types", dependsOn: ["go.mod"], exports: [] },
      { path: "pkg/server/server.go", description: "HTTP server and routing handlers", role: "handler", dependsOn: ["go.mod", "pkg/models/models.go"], exports: ["NewServer"] },
      { path: "main.go", description: "Main application entry point", role: "handler", dependsOn: ["go.mod", "pkg/server/server.go"], exports: ["main"] },
      { path: "pkg/server/server_test.go", description: "Server unit test suite", role: "test", dependsOn: ["go.mod", "pkg/models/models.go", "pkg/server/server.go"], exports: [] }
    ],
    typescript: [
      { path: "package.json", description: "Package manifest and scripts", role: "config", dependsOn: [], exports: [] },
      { path: "src/types/index.ts", description: "Shared TypeScript interfaces and DTOs", role: "types", dependsOn: ["package.json"], exports: [] },
      { path: "src/index.ts", description: "Main application entry point", role: "handler", dependsOn: ["package.json", "src/types/index.ts"], exports: [] },
      { path: "src/__tests__/index.test.ts", description: "Unit test suite", role: "test", dependsOn: ["package.json", "src/types/index.ts", "src/index.ts"], exports: [] }
    ],
    python: [
      { path: "requirements.txt", description: "Python dependencies", role: "config", dependsOn: [], exports: [] },
      { path: "app/models.py", description: "Data models and schemas", role: "types", dependsOn: ["requirements.txt"], exports: [] },
      { path: "main.py", description: "Application entry point", role: "handler", dependsOn: ["requirements.txt", "app/models.py"], exports: [] },
      { path: "tests/test_main.py", description: "Unit test suite", role: "test", dependsOn: ["requirements.txt", "app/models.py", "main.py"], exports: [] }
    ],
    java: [
      { path: "pom.xml", description: "Maven project object model", role: "config", dependsOn: [], exports: [] },
      { path: "src/main/java/com/valkyrie/Application.java", description: "Spring Boot application entry point", role: "handler", dependsOn: ["pom.xml"], exports: ["Application"] },
      { path: "src/main/java/com/valkyrie/controller/ApiController.java", description: "REST API controller", role: "handler", dependsOn: ["pom.xml"], exports: ["ApiController"] },
      { path: "src/test/java/com/valkyrie/ApplicationTests.java", description: "JUnit test suite", role: "test", dependsOn: ["pom.xml", "src/main/java/com/valkyrie/Application.java", "src/main/java/com/valkyrie/controller/ApiController.java"], exports: [] }
    ],
    cpp: [
      { path: "CMakeLists.txt", description: "CMake build configuration", role: "config", dependsOn: [], exports: [] },
      { path: "src/app.cpp", description: "Application core logic", role: "service", dependsOn: ["CMakeLists.txt"], exports: [] },
      { path: "src/main.cpp", description: "Main application entry point", role: "handler", dependsOn: ["CMakeLists.txt", "src/app.cpp"], exports: [] },
      { path: "tests/test_main.cpp", description: "C++ test suite", role: "test", dependsOn: ["CMakeLists.txt", "src/app.cpp"], exports: [] }
    ],
    csharp: [
      { path: "App.csproj", description: ".NET project manifest", role: "config", dependsOn: [], exports: [] },
      { path: "Controllers/ApiController.cs", description: "API endpoints controller", role: "handler", dependsOn: ["App.csproj"], exports: ["ApiController"] },
      { path: "Program.cs", description: "ASP.NET Core entry point", role: "handler", dependsOn: ["App.csproj", "Controllers/ApiController.cs"], exports: [] },
      { path: "Tests/AppTests.cs", description: "xUnit/NUnit test suite", role: "test", dependsOn: ["App.csproj", "Controllers/ApiController.cs"], exports: [] }
    ]
  };
  return defaultsByLang[language.toLowerCase()] || defaultsByLang.go;
}

export function buildContractPrompt(params: {
  language: string;
  projectName: string;
  scopeInstruction: string;
  prd: string;
  architecture: string;
  database: string;
  ui: string;
}): string {
  return `You are a Principal Software Architect creating a machine-readable Architecture Contract & Dependency DAG for the '${params.projectName}' (${params.language}) project.

${params.scopeInstruction}

PRD:
${params.prd}

System Architecture:
${params.architecture}

Database Schema:
${params.database}

UI/UX Spec:
${params.ui}

REQUIREMENTS:
1. Output a SINGLE valid JSON object ONLY (no prose before or after).
2. Every file MUST specify exact relative 'path', 'description', 'role' ("config" | "types" | "schema" | "service" | "handler" | "ui" | "test" | "infra"), 'dependsOn' (exact relative paths of other files in 'files' that this file imports from), and 'exports' (exact exported structs, interfaces, classes, functions, or route handlers).
3. Include foundational config/manifest files first (e.g., go.mod, package.json, requirements.txt, pom.xml, CMakeLists.txt, App.csproj) with "dependsOn": [].
4. Include at least one real unit/integration test file that depends on the source modules it tests.
5. In 'sharedContracts', concisely specify the exact module/package name, shared DTO/struct field names, API endpoint paths, HTTP methods, and database table/column names so all modules match 100%.
6. Ensure 'dependsOn' forms a Directed Acyclic Graph (no circular dependencies).

Return JSON strictly matching this schema:
{
  "moduleName": "example-service",
  "language": "${params.language}",
  "dependencies": ["dep1", "dep2"],
  "sharedContracts": "Module path, shared types, routes, and DB schema contracts...",
  "files": [
    {
      "path": "relative/path/to/file.ext",
      "description": "Single responsibility of this module",
      "role": "config",
      "dependsOn": [],
      "exports": ["SymbolName"]
    }
  ]
}`;
}

export function parseArchitectureContract(
  rawText: string,
  language: string,
  projectName: string,
  maxFiles: number
): ArchitectureContract {
  const defaultModule = projectName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "valkyrie-app";
  const contract: ArchitectureContract = {
    moduleName: defaultModule,
    language,
    dependencies: [],
    verificationCommands: getDefaultVerificationCommands(language),
    sharedContracts: "",
    files: []
  };

  try {
    const cleaned = extractJsonBlock(rawText);
    const parsed = JSON.parse(cleaned);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      if (typeof parsed.moduleName === "string" && parsed.moduleName.trim()) {
        contract.moduleName = parsed.moduleName.trim();
      }
      if (Array.isArray(parsed.dependencies)) {
        contract.dependencies = parsed.dependencies.filter((d: unknown) => typeof d === "string");
      }
      if (typeof parsed.sharedContracts === "string") {
        contract.sharedContracts = parsed.sharedContracts.trim();
      }
    }

    const rawList = Array.isArray(parsed)
      ? parsed
      : (Array.isArray(parsed?.files)
        ? parsed.files
        : (Array.isArray(parsed?.manifest)
          ? parsed.manifest
          : (Array.isArray(parsed?.fileList) ? parsed.fileList : [])));

    const seen = new Set<string>();
    const validRoles = new Set<FileRole>(["config", "types", "schema", "service", "handler", "ui", "test", "infra"]);

    for (const item of rawList) {
      let filePath = "";
      let description = "";
      let role: FileRole | undefined;
      let dependsOn: string[] = [];
      let exportsList: string[] = [];

      if (typeof item === "string") {
        filePath = item.trim();
        description = `Module ${filePath}`;
      } else if (item && typeof item === "object") {
        filePath = String(item.path || item.filename || item.file || "").trim();
        description = String(item.description || `Module ${filePath}`).trim();
        if (typeof item.role === "string" && validRoles.has(item.role as FileRole)) {
          role = item.role as FileRole;
        }
        if (Array.isArray(item.dependsOn)) {
          dependsOn = item.dependsOn.filter((d: unknown) => typeof d === "string").map((d: string) => d.trim());
        }
        if (Array.isArray(item.exports)) {
          exportsList = item.exports.filter((e: unknown) => typeof e === "string").map((e: string) => e.trim());
        }
      }

      if (!filePath || !isValidFilePath(filePath) || seen.has(filePath)) {
        continue;
      }
      seen.add(filePath);
      contract.files.push({
        path: filePath,
        description,
        role: role || inferFileRole(filePath),
        dependsOn,
        exports: exportsList
      });
    }
  } catch {
    // Caller falls back to architecture text scan or language defaults
  }

  // Enforce scope cap while prioritizing config/types/schema/service/handler/test balance
  if (contract.files.length > maxFiles) {
    const rolePriority: Record<FileRole, number> = {
      config: 0,
      types: 1,
      schema: 2,
      service: 3,
      handler: 4,
      ui: 5,
      test: 6,
      infra: 7
    };
    const indexed = contract.files.map((f, idx) => ({ f, idx }));
    indexed.sort((a, b) => {
      const diff = rolePriority[a.f.role] - rolePriority[b.f.role];
      return diff !== 0 ? diff : a.idx - b.idx;
    });
    contract.files = indexed.slice(0, maxFiles).map(x => x.f);
  }

  // Sanitize dependsOn edges: keep only references to files present in contract and disallow self-edges
  const validPaths = new Set(contract.files.map(f => f.path));
  const configPaths = contract.files.filter(f => f.role === "config").map(f => f.path);

  for (const file of contract.files) {
    const cleanedDeps = new Set<string>();
    for (const dep of file.dependsOn) {
      if (dep !== file.path && validPaths.has(dep)) {
        cleanedDeps.add(dep);
      }
    }
    // Non-config files implicitly depend on foundational manifests (e.g. go.mod, package.json)
    if (file.role !== "config") {
      for (const cfg of configPaths) {
        if (cfg !== file.path) {
          cleanedDeps.add(cfg);
        }
      }
    }
    file.dependsOn = Array.from(cleanedDeps);
  }

  return contract;
}

/**
 * Topological wave scheduler (Kahn's algorithm) that partitions files into parallelizable waves.
 * Wave 0 has zero unresolved dependencies; Wave N only depends on files from Waves 0..N-1.
 * Automatically breaks any LLM-generated dependency cycles so all files are guaranteed to be scheduled.
 */
export function buildTopologicalWaves(files: ContractFileSpec[]): ContractFileSpec[][] {
  if (files.length === 0) return [];

  const fileByPath = new Map<string, ContractFileSpec>();
  for (const f of files) {
    fileByPath.set(f.path, f);
  }

  const remaining = new Set<string>(files.map(f => f.path));
  const completed = new Set<string>();
  const waves: ContractFileSpec[][] = [];

  while (remaining.size > 0) {
    const ready: ContractFileSpec[] = [];

    for (const filePath of remaining) {
      const file = fileByPath.get(filePath)!;
      const allDepsSatisfied = file.dependsOn.every(dep => !remaining.has(dep) || completed.has(dep));
      if (allDepsSatisfied) {
        ready.push(file);
      }
    }

    if (ready.length === 0) {
      // Break cycle deterministically by picking the file with fewest remaining unresolved deps
      let bestFile: ContractFileSpec | null = null;
      let bestUnresolved = Number.POSITIVE_INFINITY;
      for (const filePath of remaining) {
        const file = fileByPath.get(filePath)!;
        const unresolvedCount = file.dependsOn.filter(dep => remaining.has(dep) && !completed.has(dep)).length;
        if (unresolvedCount < bestUnresolved) {
          bestUnresolved = unresolvedCount;
          bestFile = file;
        }
      }
      if (bestFile) {
        ready.push(bestFile);
      }
    }

    waves.push(ready);
    for (const f of ready) {
      remaining.delete(f.path);
      completed.add(f.path);
    }
  }

  return waves;
}

/**
 * Extracts public symbol signatures, package/module declarations, types, interfaces,
 * structs, classes, and exported function headers from a generated source file.
 * Gives downstream waves exact cross-file contracts without bloating prompts.
 */
export function extractPublicSignatures(filePath: string, content: string): string {
  const base = path.basename(filePath).toLowerCase();
  // Config/manifest files are small and critical verbatim (module names, dependencies, scripts)
  if (FOUNDATIONAL_FILES.has(base) || base.endsWith(".csproj") || base.endsWith(".sql") || content.length <= 1800) {
    return content.trim();
  }

  const ext = path.extname(filePath).toLowerCase();
  const lines = content.split(/\r?\n/);
  const extracted: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) continue;

    let keep = false;
    if (ext === ".go") {
      keep = /^(package\s+\w+|type\s+[A-Z]\w*|func\s+(\([^)]+\)\s+)?[A-Z]\w*|const\s+[A-Z]\w*|var\s+[A-Z]\w*)/.test(trimmed);
    } else if (ext === ".ts" || ext === ".tsx" || ext === ".js" || ext === ".jsx") {
      keep = /^(export\s+|interface\s+|type\s+|class\s+|async\s+function\s+|function\s+|app\.(get|post|put|patch|delete)\(|router\.(get|post|put|patch|delete)\()/.test(trimmed);
    } else if (ext === ".py") {
      keep = /^(class\s+\w+|async\s+def\s+\w+|def\s+\w+|@\w+\.(get|post|put|patch|delete|route)\()/.test(trimmed);
    } else if (ext === ".java" || ext === ".cs") {
      keep = /^(package\s+|namespace\s+|public\s+|@(RestController|Controller|Service|Repository|GetMapping|PostMapping|PutMapping|DeleteMapping|RequestMapping))/.test(trimmed);
    } else if (ext === ".cpp" || ext === ".h" || ext === ".c") {
      keep = /^(namespace\s+|class\s+|struct\s+|enum\s+|#include\s+|[\w:<>*&\s]+\s+\w+\s*\([^;]*\)\s*(\{|;)?$)/.test(trimmed);
    }

    if (keep) {
      extracted.push(line);
      // Include struct/interface/class body lines (up to 15 lines) so field names & types are visible
      if (/^(type\s+\w+\s+struct|type\s+\w+\s+interface|export\s+(interface|type)\s+|interface\s+|class\s+)/.test(trimmed) && trimmed.includes("{") && !trimmed.includes("}")) {
        let depth = (trimmed.match(/\{/g) || []).length - (trimmed.match(/\}/g) || []).length;
        for (let j = i + 1; j < Math.min(lines.length, i + 20) && depth > 0; j++) {
          extracted.push(lines[j]);
          depth += (lines[j].match(/\{/g) || []).length - (lines[j].match(/\}/g) || []).length;
          i = j;
        }
      }
    }
  }

  if (extracted.length === 0) {
    return content.slice(0, 1500).trim();
  }

  return extracted.join("\n").slice(0, 3500).trim();
}

/**
 * Builds rich, exact cross-file dependency context for a target file from already-generated files.
 * Direct dependencies are included in full (up to per-file budget); other foundation/types files
 * are included via extracted public signatures so imports and types always align.
 */
export function buildDependencyContext(
  targetFile: ContractFileSpec,
  generatedFiles: Map<string, string>,
  maxTotalChars: number = 14000
): string {
  if (generatedFiles.size === 0) return "";

  const sections: string[] = [];
  let usedChars = 0;

  const prioritizedPaths: Array<{ filePath: string; full: boolean }> = [];
  const added = new Set<string>();

  // 1. Direct dependencies first (verbatim if reasonably sized, else full signatures)
  for (const dep of targetFile.dependsOn) {
    if (generatedFiles.has(dep) && !added.has(dep)) {
      prioritizedPaths.push({ filePath: dep, full: true });
      added.add(dep);
    }
  }

  // 2. Remaining generated files via compact public signatures for global symbol awareness
  for (const existingPath of generatedFiles.keys()) {
    if (existingPath !== targetFile.path && !added.has(existingPath)) {
      prioritizedPaths.push({ filePath: existingPath, full: false });
      added.add(existingPath);
    }
  }

  for (const { filePath, full } of prioritizedPaths) {
    if (usedChars >= maxTotalChars) break;
    const raw = generatedFiles.get(filePath) || "";
    if (!raw.trim()) continue;

    const snippet = full && raw.length <= 4500
      ? raw.trim()
      : extractPublicSignatures(filePath, raw);

    const remainingBudget = maxTotalChars - usedChars;
    if (remainingBudget < 200) break;

    const bounded = snippet.length > remainingBudget
      ? snippet.slice(0, remainingBudget) + "\n// ...[truncated]"
      : snippet;

    const label = full ? "DIRECT DEPENDENCY" : "EXISTING MODULE SIGNATURES";
    const block = `=== ${label}: ${filePath} ===\n${bounded}`;
    sections.push(block);
    usedChars += block.length;
  }

  return sections.join("\n\n");
}

/**
 * Generates deterministic non-LLM baseline scaffolding files (e.g., .gitignore, tsconfig.json)
 * if they do not already exist, avoiding wasted tokens on boilerplate.
 */
export function ensureDeterministicScaffolds(
  projectDir: string,
  language: string
): string[] {
  const created: string[] = [];
  const gitignorePath = resolveSafePath(projectDir, ".gitignore");
  if (gitignorePath && !fs.existsSync(gitignorePath)) {
    const gitignoreContent = [
      "node_modules/",
      "dist/",
      "build/",
      ".env",
      "*.log",
      "__pycache__/",
      "*.pyc",
      ".venv/",
      "target/",
      "bin/",
      "obj/"
    ].join("\n") + "\n";
    fs.writeFileSync(gitignorePath, gitignoreContent, "utf-8");
    created.push(".gitignore");
  }

  if (language.toLowerCase() === "typescript") {
    const tsconfigPath = resolveSafePath(projectDir, "tsconfig.json");
    if (tsconfigPath && !fs.existsSync(tsconfigPath)) {
      const tsconfig = {
        compilerOptions: {
          target: "ES2022",
          module: "CommonJS",
          moduleResolution: "Node",
          outDir: "./dist",
          rootDir: "./src",
          strict: true,
          esModuleInterop: true,
          skipLibCheck: true,
          forceConsistentCasingInFileNames: true
        },
        include: ["src/**/*"],
        exclude: ["node_modules", "dist"]
      };
      fs.writeFileSync(tsconfigPath, JSON.stringify(tsconfig, null, 2) + "\n", "utf-8");
      created.push("tsconfig.json");
    }
  }

  return created;
}
