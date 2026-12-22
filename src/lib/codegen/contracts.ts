import path from "path";
import { extractJsonBlock, isValidFilePath, normalizeVirtualPath } from "./path-safety";

export type FileRole =
  | "docs"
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
  satisfies?: string[];
}

export interface VerificationCommands {
  install?: string[];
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
  "app.csproj",
]);

export function inferFileRole(filePath: string): FileRole {
  const lower = filePath.toLowerCase();
  const base = path.posix.basename(lower);
  if (lower.startsWith("docs/") || lower.endsWith(".md")) return "docs";
  if (
    FOUNDATIONAL_FILES.has(base) ||
    base.endsWith(".csproj") ||
    lower.endsWith(".json") ||
    lower.endsWith(".toml") ||
    lower.endsWith(".mod")
  ) {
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
  if (
    lower.includes("type") ||
    lower.includes("model") ||
    lower.includes("interface") ||
    lower.includes("dto") ||
    lower.includes("entity")
  ) {
    return "types";
  }
  if (
    lower.includes("handler") ||
    lower.includes("controller") ||
    lower.includes("route") ||
    lower.includes("server") ||
    base === "main.go" ||
    base === "main.py" ||
    base === "index.ts" ||
    base === "program.cs"
  ) {
    return "handler";
  }
  if (lower.endsWith(".tsx") || lower.endsWith(".jsx") || lower.endsWith(".css") || lower.endsWith(".html")) {
    return "ui";
  }
  if (
    base === "dockerfile" ||
    lower.includes("terraform") ||
    lower.includes("k8s") ||
    lower.includes("docker-compose") ||
    lower.startsWith(".github/")
  ) {
    return "infra";
  }
  return "service";
}

export function getDefaultVerificationCommands(language: string): VerificationCommands {
  switch (language.toLowerCase()) {
    case "go":
      return {
        install: ["go", "mod", "tidy"],
        build: ["go", "build", "./..."],
        lint: ["go", "vet", "./..."],
        test: ["go", "test", "-v", "./..."],
      };
    case "typescript":
      return {
        install: ["npm", "install", "--no-audit", "--no-fund", "--ignore-scripts"],
        build: ["npx", "tsc", "--noEmit"],
        test: ["npm", "test"],
      };
    case "python":
      return {
        install: ["pip", "install", "-r", "requirements.txt"],
        build: ["python3", "-m", "compileall", "-q", "."],
        test: ["python3", "-m", "unittest", "discover", "-v"],
      };
    case "java":
      return {
        build: ["mvn", "-B", "compile"],
        test: ["mvn", "-B", "test"],
      };
    case "cpp":
      return {
        install: ["cmake", "-B", "build"],
        build: ["cmake", "--build", "build"],
        test: ["ctest", "--test-dir", "build", "--output-on-failure"],
      };
    case "csharp":
      return {
        install: ["dotnet", "restore"],
        build: ["dotnet", "build", "--no-restore"],
        test: ["dotnet", "test", "--no-build"],
      };
    default:
      return {};
  }
}

export function getScopeMaxFiles(scope: string): { maxFiles: number; instruction: string } {
  switch (scope.toLowerCase()) {
    case "small":
      return {
        maxFiles: 8,
        instruction: "Target a compact, focused service layout of 5 to 8 well-structured source and test files.",
      };
    case "large":
      return {
        maxFiles: 18,
        instruction:
          "Target an enterprise-grade modular layout of 12 to 18 source, repository, middleware, schema, and test files.",
      };
    default:
      return {
        maxFiles: 12,
        instruction: "Target a clean, production-grade modular layout of 8 to 12 source and test files.",
      };
  }
}

export function getDefaultContractFiles(language: string): ContractFileSpec[] {
  const defaultsByLang: Record<string, ContractFileSpec[]> = {
    go: [
      { path: "go.mod", description: "Go module definition and dependencies", role: "config", dependsOn: [], exports: [] },
      { path: "pkg/models/models.go", description: "Domain structs and DTOs", role: "types", dependsOn: ["go.mod"], exports: [] },
      { path: "pkg/service/service.go", description: "Core business logic service", role: "service", dependsOn: ["go.mod", "pkg/models/models.go"], exports: ["NewService"] },
      { path: "pkg/server/server.go", description: "HTTP server, middleware, and route handlers", role: "handler", dependsOn: ["go.mod", "pkg/models/models.go", "pkg/service/service.go"], exports: ["NewServer"] },
      { path: "main.go", description: "Application entry point and graceful shutdown", role: "handler", dependsOn: ["go.mod", "pkg/server/server.go"], exports: ["main"] },
      { path: "pkg/server/server_test.go", description: "Automated unit and HTTP handler tests", role: "test", dependsOn: ["go.mod", "pkg/models/models.go", "pkg/server/server.go"], exports: [] },
    ],
    typescript: [
      { path: "package.json", description: "Package manifest, dependencies, and scripts", role: "config", dependsOn: [], exports: [] },
      { path: "src/types/index.ts", description: "Shared TypeScript interfaces and DTOs", role: "types", dependsOn: ["package.json"], exports: [] },
      { path: "src/services/appService.ts", description: "Core domain business service", role: "service", dependsOn: ["package.json", "src/types/index.ts"], exports: [] },
      { path: "src/index.ts", description: "HTTP server entry point and route handlers", role: "handler", dependsOn: ["package.json", "src/types/index.ts", "src/services/appService.ts"], exports: [] },
      { path: "src/__tests__/app.test.ts", description: "Automated unit test suite", role: "test", dependsOn: ["package.json", "src/types/index.ts", "src/services/appService.ts", "src/index.ts"], exports: [] },
    ],
    python: [
      { path: "requirements.txt", description: "Pinned Python dependencies", role: "config", dependsOn: [], exports: [] },
      { path: "app/models.py", description: "Domain models and validation schemas", role: "types", dependsOn: ["requirements.txt"], exports: [] },
      { path: "app/service.py", description: "Core business service layer", role: "service", dependsOn: ["requirements.txt", "app/models.py"], exports: [] },
      { path: "main.py", description: "HTTP API entry point", role: "handler", dependsOn: ["requirements.txt", "app/models.py", "app/service.py"], exports: [] },
      { path: "tests/test_main.py", description: "Automated unittest test suite", role: "test", dependsOn: ["requirements.txt", "app/models.py", "app/service.py", "main.py"], exports: [] },
    ],
    java: [
      { path: "pom.xml", description: "Maven project object model", role: "config", dependsOn: [], exports: [] },
      { path: "src/main/java/com/valkyrie/model/DomainModels.java", description: "Domain records and DTOs", role: "types", dependsOn: ["pom.xml"], exports: ["DomainModels"] },
      { path: "src/main/java/com/valkyrie/service/CoreService.java", description: "Core domain service", role: "service", dependsOn: ["pom.xml", "src/main/java/com/valkyrie/model/DomainModels.java"], exports: ["CoreService"] },
      { path: "src/main/java/com/valkyrie/controller/ApiController.java", description: "REST API controller", role: "handler", dependsOn: ["pom.xml", "src/main/java/com/valkyrie/service/CoreService.java"], exports: ["ApiController"] },
      { path: "src/main/java/com/valkyrie/Application.java", description: "Spring Boot entry point", role: "handler", dependsOn: ["pom.xml"], exports: ["Application"] },
      { path: "src/test/java/com/valkyrie/ApplicationTests.java", description: "JUnit 5 test suite", role: "test", dependsOn: ["pom.xml", "src/main/java/com/valkyrie/service/CoreService.java", "src/main/java/com/valkyrie/controller/ApiController.java"], exports: [] },
    ],
    cpp: [
      { path: "CMakeLists.txt", description: "CMake build configuration", role: "config", dependsOn: [], exports: [] },
      { path: "include/app.hpp", description: "Core types and service interface", role: "types", dependsOn: ["CMakeLists.txt"], exports: [] },
      { path: "src/app.cpp", description: "Core domain implementation", role: "service", dependsOn: ["CMakeLists.txt", "include/app.hpp"], exports: [] },
      { path: "src/main.cpp", description: "Application entry point", role: "handler", dependsOn: ["CMakeLists.txt", "include/app.hpp", "src/app.cpp"], exports: [] },
      { path: "tests/test_main.cpp", description: "Automated C++ test suite", role: "test", dependsOn: ["CMakeLists.txt", "include/app.hpp", "src/app.cpp"], exports: [] },
    ],
    csharp: [
      { path: "App.csproj", description: ".NET 8 project manifest", role: "config", dependsOn: [], exports: [] },
      { path: "Models/DomainModels.cs", description: "Domain records and DTOs", role: "types", dependsOn: ["App.csproj"], exports: [] },
      { path: "Services/CoreService.cs", description: "Core domain service", role: "service", dependsOn: ["App.csproj", "Models/DomainModels.cs"], exports: [] },
      { path: "Controllers/ApiController.cs", description: "ASP.NET Core API controller", role: "handler", dependsOn: ["App.csproj", "Models/DomainModels.cs", "Services/CoreService.cs"], exports: [] },
      { path: "Program.cs", description: "ASP.NET Core entry point", role: "handler", dependsOn: ["App.csproj", "Controllers/ApiController.cs"], exports: [] },
      { path: "Tests/AppTests.cs", description: "xUnit automated test suite", role: "test", dependsOn: ["App.csproj", "Services/CoreService.cs"], exports: [] },
    ],
  };
  return defaultsByLang[language.toLowerCase()] || defaultsByLang.typescript;
}

export function buildContractPrompt(params: {
  language: string;
  projectName: string;
  scopeInstruction: string;
  workspaceTopology?: string;
  prd: string;
  architecture: string;
  openapi?: string;
  asyncapi?: string;
  database: string;
  ui: string;
  security: string;
}): string {
  const topologyGuidance =
    params.workspaceTopology === "monorepo"
      ? "MONOREPO / MULTI-SERVICE TOPOLOGY: Organize the workspace as a clean multi-service monorepo with `packages/contracts/` for shared types/schemas, `services/<domain-service>/` for each bounded context, a root workspace manifest, and cross-service integration tests."
      : "SINGLE-SERVICE TOPOLOGY: Organize as a clean modular single-service repository.";

  return `You are a Principal Software Architect creating a machine-readable Architecture Contract & Dependency DAG for the '${params.projectName}' (${params.language}) enterprise project.

${params.scopeInstruction}
${topologyGuidance}

PRD:
${params.prd.slice(0, 8000)}

System Architecture:
${params.architecture.slice(0, 8000)}

${params.openapi ? `OpenAPI 3.1 Contract:\n${params.openapi.slice(0, 4500)}\n` : ""}${params.asyncapi ? `AsyncAPI 3.0 Event Contract:\n${params.asyncapi.slice(0, 3000)}\n` : ""}
Database Schema:
${params.database.slice(0, 5000)}

UI/UX Spec:
${params.ui.slice(0, 3000)}

Security Threat Model:
${params.security.slice(0, 4000)}

REQUIREMENTS:
1. Output a SINGLE valid JSON object ONLY (no prose before or after).
2. Every file MUST specify exact relative 'path', 'description', 'role' ("config" | "types" | "schema" | "service" | "handler" | "ui" | "test" | "infra"), 'dependsOn' (exact relative paths of other files in 'files' that this file imports from), 'exports' (exact exported types, classes, functions, or handlers), and 'satisfies' (array of PRD requirement IDs like ["FR-001", "SEC-001"] implemented or tested by this file).
3. Include foundational config/manifest files first (e.g., package.json, go.mod, requirements.txt, pom.xml, CMakeLists.txt, App.csproj) with "dependsOn": [].
4. Include at least one substantive unit/integration test file that depends on the modules it tests.
5. In 'sharedContracts', concisely specify exact module/package name, shared DTO/struct field names, API endpoint paths from OpenAPI, HTTP methods, auth header contracts, environment variables, and DB table/column names so all modules align 100%.
6. Ensure 'dependsOn' forms a strict Directed Acyclic Graph (no circular dependencies).

Return JSON strictly matching this schema:
{
  "moduleName": "example-service",
  "language": "${params.language}",
  "dependencies": ["dep1", "dep2"],
  "sharedContracts": "Module path, shared types, routes, env vars, auth headers, and DB schema contracts...",
  "files": [
    {
      "path": "relative/path/to/file.ext",
      "description": "Single responsibility of this module",
      "role": "config",
      "dependsOn": [],
      "exports": ["SymbolName"],
      "satisfies": ["FR-001"]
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
  const defaultModule =
    projectName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "valkyrie-app";

  const contract: ArchitectureContract = {
    moduleName: defaultModule,
    language,
    dependencies: [],
    verificationCommands: getDefaultVerificationCommands(language),
    sharedContracts: "",
    files: [],
  };

  try {
    const cleaned = extractJsonBlock(rawText);
    const parsed = JSON.parse(cleaned);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      if (typeof parsed.moduleName === "string" && parsed.moduleName.trim()) {
        contract.moduleName = parsed.moduleName.trim();
      }
      if (Array.isArray(parsed.dependencies)) {
        contract.dependencies = parsed.dependencies.filter((d: unknown): d is string => typeof d === "string");
      }
      if (typeof parsed.sharedContracts === "string") {
        contract.sharedContracts = parsed.sharedContracts.trim();
      }
    }

    const rawList = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.files)
        ? parsed.files
        : Array.isArray(parsed?.manifest)
          ? parsed.manifest
          : [];

    const seen = new Set<string>();
    const validRoles = new Set<FileRole>(["config", "types", "schema", "service", "handler", "ui", "test", "infra"]);

    for (const item of rawList) {
      let filePath = "";
      let description = "";
      let role: FileRole | undefined;
      let dependsOn: string[] = [];
      let exportsList: string[] = [];
      let satisfiesList: string[] = [];

      if (typeof item === "string") {
        filePath = normalizeVirtualPath(item);
        description = `Module ${filePath}`;
      } else if (item && typeof item === "object") {
        filePath = normalizeVirtualPath(String(item.path || item.filename || item.file || ""));
        description = String(item.description || `Module ${filePath}`).trim();
        if (typeof item.role === "string" && validRoles.has(item.role as FileRole)) {
          role = item.role as FileRole;
        }
        if (Array.isArray(item.dependsOn)) {
          dependsOn = item.dependsOn
            .filter((d: unknown): d is string => typeof d === "string")
            .map((d: string) => normalizeVirtualPath(d));
        }
        if (Array.isArray(item.exports)) {
          exportsList = item.exports
            .filter((e: unknown): e is string => typeof e === "string")
            .map((e: string) => e.trim());
        }
        if (Array.isArray(item.satisfies)) {
          satisfiesList = item.satisfies
            .filter((s: unknown): s is string => typeof s === "string")
            .map((s: string) => s.trim());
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
        exports: exportsList,
        ...(satisfiesList.length > 0 ? { satisfies: satisfiesList } : {}),
      });
    }
  } catch {
    // Fall back below
  }

  if (contract.files.length === 0) {
    contract.files = getDefaultContractFiles(language);
  }

  if (contract.files.length > maxFiles) {
    const rolePriority: Record<FileRole, number> = {
      config: 0,
      types: 1,
      schema: 2,
      service: 3,
      handler: 4,
      ui: 5,
      test: 6,
      infra: 7,
      docs: 8,
    };
    const indexed = contract.files.map((f, idx) => ({ f, idx }));
    indexed.sort((a, b) => {
      const diff = rolePriority[a.f.role] - rolePriority[b.f.role];
      return diff !== 0 ? diff : a.idx - b.idx;
    });
    contract.files = indexed.slice(0, maxFiles).map((x) => x.f);
  }

  const validPaths = new Set(contract.files.map((f) => f.path));
  const configPaths = contract.files.filter((f) => f.role === "config").map((f) => f.path);

  for (const file of contract.files) {
    const cleanedDeps = new Set<string>();
    for (const dep of file.dependsOn) {
      if (dep !== file.path && validPaths.has(dep)) {
        cleanedDeps.add(dep);
      }
    }
    if (file.role !== "config") {
      for (const cfg of configPaths) {
        if (cfg !== file.path) cleanedDeps.add(cfg);
      }
    }
    file.dependsOn = Array.from(cleanedDeps);
  }

  return contract;
}

/**
 * Cycle-safe Kahn's topological wave scheduler.
 */
export function buildTopologicalWaves(files: ContractFileSpec[]): ContractFileSpec[][] {
  if (files.length === 0) return [];

  const fileByPath = new Map<string, ContractFileSpec>();
  for (const f of files) {
    fileByPath.set(f.path, f);
  }

  const remaining = new Set<string>(files.map((f) => f.path));
  const completed = new Set<string>();
  const waves: ContractFileSpec[][] = [];

  while (remaining.size > 0) {
    const ready: ContractFileSpec[] = [];

    for (const filePath of remaining) {
      const file = fileByPath.get(filePath)!;
      const allDepsSatisfied = file.dependsOn.every((dep) => !remaining.has(dep) || completed.has(dep));
      if (allDepsSatisfied) {
        ready.push(file);
      }
    }

    if (ready.length === 0) {
      let bestFile: ContractFileSpec | null = null;
      let bestUnresolved = Number.POSITIVE_INFINITY;
      for (const filePath of remaining) {
        const file = fileByPath.get(filePath)!;
        const unresolvedCount = file.dependsOn.filter((dep) => remaining.has(dep) && !completed.has(dep)).length;
        if (unresolvedCount < bestUnresolved) {
          bestUnresolved = unresolvedCount;
          bestFile = file;
        }
      }
      if (bestFile) ready.push(bestFile);
    }

    waves.push(ready);
    for (const f of ready) {
      remaining.delete(f.path);
      completed.add(f.path);
    }
  }

  return waves;
}

export function extractPublicSignatures(filePath: string, content: string): string {
  const base = path.posix.basename(filePath).toLowerCase();
  if (FOUNDATIONAL_FILES.has(base) || base.endsWith(".csproj") || base.endsWith(".sql") || content.length <= 1800) {
    return content.trim();
  }

  const ext = path.posix.extname(filePath).toLowerCase();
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
    } else if (ext === ".cpp" || ext === ".h" || ext === ".hpp" || ext === ".c") {
      keep = /^(namespace\s+|class\s+|struct\s+|enum\s+|#include\s+|[\w:<>*&\s]+\s+\w+\s*\([^;]*\)\s*(\{|;)?$)/.test(trimmed);
    }

    if (keep) {
      extracted.push(line);
      if (
        /^(type\s+\w+\s+struct|type\s+\w+\s+interface|export\s+(interface|type)\s+|interface\s+|class\s+)/.test(trimmed) &&
        trimmed.includes("{") &&
        !trimmed.includes("}")
      ) {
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

export function buildDependencyContext(
  targetFile: ContractFileSpec,
  generatedFiles: Map<string, string>,
  maxTotalChars: number = 14_000
): string {
  if (generatedFiles.size === 0) return "";

  const sections: string[] = [];
  let usedChars = 0;
  const prioritized: Array<{ filePath: string; full: boolean }> = [];
  const added = new Set<string>();

  for (const dep of targetFile.dependsOn) {
    if (generatedFiles.has(dep) && !added.has(dep)) {
      prioritized.push({ filePath: dep, full: true });
      added.add(dep);
    }
  }
  for (const existingPath of generatedFiles.keys()) {
    if (existingPath !== targetFile.path && !added.has(existingPath) && !existingPath.startsWith("docs/")) {
      prioritized.push({ filePath: existingPath, full: false });
      added.add(existingPath);
    }
  }

  for (const { filePath, full } of prioritized) {
    if (usedChars >= maxTotalChars) break;
    const raw = generatedFiles.get(filePath) || "";
    if (!raw.trim()) continue;

    const snippet = full && raw.length <= 4500 ? raw.trim() : extractPublicSignatures(filePath, raw);
    const remainingBudget = maxTotalChars - usedChars;
    if (remainingBudget < 200) break;

    const bounded =
      snippet.length > remainingBudget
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
 * Generates deterministic non-LLM baseline scaffolding files (virtual, no disk writes).
 */
export function buildDeterministicScaffolds(
  language: string,
  existingPaths: Set<string>
): Array<{ path: string; content: string; role: FileRole }> {
  const results: Array<{ path: string; content: string; role: FileRole }> = [];

  if (!existingPaths.has(".gitignore")) {
    results.push({
      path: ".gitignore",
      role: "config",
      content:
        [
          "node_modules/",
          "dist/",
          "build/",
          ".env",
          ".env.local",
          "*.log",
          "__pycache__/",
          "*.pyc",
          ".venv/",
          "target/",
          "bin/",
          "obj/",
        ].join("\n") + "\n",
    });
  }

  if (language.toLowerCase() === "typescript" && !existingPaths.has("tsconfig.json")) {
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
        forceConsistentCasingInFileNames: true,
      },
      include: ["src/**/*"],
      exclude: ["node_modules", "dist"],
    };
    results.push({
      path: "tsconfig.json",
      role: "config",
      content: JSON.stringify(tsconfig, null, 2) + "\n",
    });
  }

  if (!existingPaths.has("LICENSE")) {
    const year = new Date().getFullYear();
    results.push({
      path: "LICENSE",
      role: "docs",
      content: `MIT License\n\nCopyright (c) ${year}\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, subject to the following conditions:\n\nThe above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.\n`,
    });
  }

  return results;
}

/**
 * Strips leading/trailing markdown code fences if an LLM wraps raw source code in ```lang ... ```.
 */
export function stripCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^```[a-zA-Z0-9_+-]*\r?\n([\s\S]*?)\r?\n```$/);
  if (match && match[1] !== undefined) {
    return match[1].trim() + "\n";
  }
  return trimmed + "\n";
}
