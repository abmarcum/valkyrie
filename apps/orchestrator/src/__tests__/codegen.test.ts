import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import {
  parseArchitectureContract,
  buildTopologicalWaves,
  extractPublicSignatures,
  buildDependencyContext,
  ensureDeterministicScaffolds
} from "../codegen/contracts";
import { selectModelForTier } from "../codegen/llmClient";
import {
  applySurgicalEdit,
  runStaticSecurityScan,
  runAllowlistedCheck,
  executeSandboxTool
} from "../codegen/sandboxTools";
import {
  resolveSafePathNoSymlink,
  isGitInternalPath
} from "../codegen/pathSafety";
import {
  boundToolResultContent,
  compactMessageHistory
} from "../codegen/agentLoop";
import { createZipBuffer, crc32 } from "../codegen/zipBuilder";

describe("Phase 2: Contract-First Architecture & Dependency DAG", () => {
  it("parses structured architecture contract JSON, sanitizes invalid paths, and adds implicit config deps", () => {
    const raw = `\`\`\`json
    {
      "moduleName": "billing-api",
      "language": "go",
      "dependencies": ["github.com/gofiber/fiber/v2"],
      "sharedContracts": "Module billing-api; Invoice struct { ID string; Amount int64 }",
      "files": [
        { "path": "go.mod", "description": "Go module", "role": "config", "dependsOn": [], "exports": [] },
        { "path": "../escape.go", "description": "Bad path", "role": "service", "dependsOn": [], "exports": [] },
        { "path": "pkg/models/invoice.go", "description": "Models", "role": "types", "dependsOn": [], "exports": ["Invoice"] },
        { "path": "pkg/server/server.go", "description": "HTTP handlers", "role": "handler", "dependsOn": ["pkg/models/invoice.go"], "exports": ["NewServer"] },
        { "path": "pkg/server/server_test.go", "description": "Unit tests", "role": "test", "dependsOn": ["pkg/server/server.go"], "exports": [] }
      ]
    }
    \`\`\``;

    const contract = parseArchitectureContract(raw, "go", "Billing API", 8);
    expect(contract.moduleName).toBe("billing-api");
    expect(contract.files.map(f => f.path)).toEqual([
      "go.mod",
      "pkg/models/invoice.go",
      "pkg/server/server.go",
      "pkg/server/server_test.go"
    ]);
    // Non-config files implicitly depend on go.mod
    expect(contract.files[1].dependsOn).toContain("go.mod");
    expect(contract.files[2].dependsOn).toContain("pkg/models/invoice.go");
  });

  it("partitions files into topological waves and breaks dependency cycles safely", () => {
    const contract = parseArchitectureContract(JSON.stringify({
      files: [
        { path: "go.mod", description: "mod", role: "config", dependsOn: [], exports: [] },
        { path: "pkg/models/user.go", description: "models", role: "types", dependsOn: ["go.mod"], exports: ["User"] },
        { path: "pkg/service/user.go", description: "service", role: "service", dependsOn: ["pkg/models/user.go"], exports: ["UserService"] },
        { path: "pkg/service/audit.go", description: "audit", role: "service", dependsOn: ["pkg/models/user.go"], exports: ["AuditService"] },
        { path: "main.go", description: "entry", role: "handler", dependsOn: ["pkg/service/user.go", "pkg/service/audit.go"], exports: ["main"] }
      ]
    }), "go", "App", 8);

    const waves = buildTopologicalWaves(contract.files);
    expect(waves.length).toBe(4);
    expect(waves[0].map(f => f.path)).toEqual(["go.mod"]);
    expect(waves[1].map(f => f.path)).toEqual(["pkg/models/user.go"]);
    expect(waves[2].map(f => f.path).sort()).toEqual(["pkg/service/audit.go", "pkg/service/user.go"]);
    expect(waves[3].map(f => f.path)).toEqual(["main.go"]);

    // Cycle breaking test
    const cyclic = [
      { path: "a.ts", description: "a", role: "service" as const, dependsOn: ["b.ts"], exports: [] },
      { path: "b.ts", description: "b", role: "service" as const, dependsOn: ["a.ts"], exports: [] }
    ];
    const cyclicWaves = buildTopologicalWaves(cyclic);
    const flattened = cyclicWaves.flat().map(f => f.path).sort();
    expect(flattened).toEqual(["a.ts", "b.ts"]);
  });

  it("extracts public signatures and builds cross-file dependency context", () => {
    const generated = new Map<string, string>();
    generated.set("go.mod", "module billing-api\n\ngo 1.23\n");
    generated.set(
      "pkg/models/invoice.go",
      `package models\n\ntype Invoice struct {\n  ID string\n  AmountCents int64\n}\n\nfunc NewInvoice(id string) *Invoice {\n  return &Invoice{ID: id}\n}\n`
    );

    const sigs = extractPublicSignatures("pkg/models/invoice.go", generated.get("pkg/models/invoice.go")!);
    expect(sigs).toContain("type Invoice struct");
    expect(sigs).toContain("func NewInvoice");

    const ctx = buildDependencyContext(
      { path: "pkg/server/server.go", description: "server", role: "handler", dependsOn: ["go.mod", "pkg/models/invoice.go"], exports: [] },
      generated
    );
    expect(ctx).toContain("DIRECT DEPENDENCY: go.mod");
    expect(ctx).toContain("module billing-api");
    expect(ctx).toContain("DIRECT DEPENDENCY: pkg/models/invoice.go");
  });

  it("routes fast tier models per provider while preserving primary model for coding/reasoning", () => {
    expect(selectModelForTier("anthropic", "claude-sonnet-5", "coding")).toBe("claude-sonnet-5");
    expect(selectModelForTier("anthropic", "claude-sonnet-5", "fast")).toBe("claude-3-5-haiku-20241022");
    expect(selectModelForTier("openai", "gpt-5.6-luna", "fast")).toBe("gpt-4o-mini");
    expect(selectModelForTier("google", "gemini-3.6-flash", "fast")).toBe("gemini-2.5-flash");
    expect(selectModelForTier("ollama", "qwen3-coder:latest", "fast")).toBe("qwen3-coder:latest");
  });
});

describe("Phase 3: Sandboxed Surgical Edits & Static OWASP Security Scanner", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "valkyrie-codegen-test-"));
  });

  afterEach(() => {
    if (fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("creates deterministic scaffolds (.gitignore, tsconfig.json) without overwriting existing ones", () => {
    const created = ensureDeterministicScaffolds(tmpDir, "typescript");
    expect(created).toEqual([".gitignore", "tsconfig.json"]);
    expect(fs.existsSync(path.join(tmpDir, ".gitignore"))).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, "tsconfig.json"))).toBe(true);
  });

  it("applies surgical edits safely and rejects ambiguous or traversal edits", () => {
    const file = path.join(tmpDir, "app.ts");
    fs.writeFileSync(file, "export function add(a: number, b: number) {\n  return a - b;\n}\n", "utf-8");

    const res = applySurgicalEdit(tmpDir, "app.ts", "return a - b;", "return a + b;");
    expect(res.isError).toBe(false);
    expect(res.modifiedFile).toBe("app.ts");
    expect(fs.readFileSync(file, "utf-8")).toContain("return a + b;");

    const traversal = applySurgicalEdit(tmpDir, "../escape.ts", "a", "b");
    expect(traversal.isError).toBe(true);
  });

  it("detects common static OWASP vulnerabilities and passes clean code", async () => {
    fs.writeFileSync(
      path.join(tmpDir, "unsafe.ts"),
      "const res = eval(userInput);\nconst html = { dangerouslySetInnerHTML: { __html: raw } };\n",
      "utf-8"
    );

    const findings = runStaticSecurityScan(tmpDir);
    expect(findings.length).toBeGreaterThanOrEqual(2);
    expect(findings.some(f => f.rule === "CODE_INJECTION_EVAL")).toBe(true);
    expect(findings.some(f => f.rule === "XSS_DANGEROUS_HTML")).toBe(true);

    const toolRes = await executeSandboxTool(tmpDir, "typescript", "run_check", { check: "security_scan" });
    expect(toolRes.isError).toBe(true);
    expect(toolRes.content).toContain("CODE_INJECTION_EVAL");

    fs.writeFileSync(path.join(tmpDir, "unsafe.ts"), "export const sum = (a: number, b: number) => a + b;\n", "utf-8");
    const cleanRes = await executeSandboxTool(tmpDir, "typescript", "run_check", { check: "security_scan" });
    expect(cleanRes.isError).toBe(false);
  });

  it("detects Python deserialization, Go shell exec, and hardcoded JWT secrets", () => {
    fs.writeFileSync(path.join(tmpDir, "loader.py"), "import yaml, pickle\ndata = yaml.load(raw)\nobj = pickle.loads(buf)\n", "utf-8");
    fs.writeFileSync(path.join(tmpDir, "cmd.go"), 'package main\nfunc run() { exec.Command("sh", "-c", userCmd) }\n', "utf-8");
    fs.writeFileSync(path.join(tmpDir, "auth.ts"), 'const JWT_SECRET = "my_hardcoded_secret_key";\n', "utf-8");

    const findings = runStaticSecurityScan(tmpDir);
    expect(findings.some(f => f.rule === "INSECURE_DESERIALIZATION")).toBe(true);
    expect(findings.some(f => f.rule === "GO_SHELL_COMMAND")).toBe(true);
    expect(findings.some(f => f.rule === "HARDCODED_JWT_SECRET")).toBe(true);
  });

  it("blocks symlink escapes and .git internal path access", () => {
    const outsideFile = path.join(os.tmpdir(), `valkyrie-outside-${Date.now()}.txt`);
    fs.writeFileSync(outsideFile, "secret-outside", "utf-8");
    const linkPath = path.join(tmpDir, "escape.txt");
    fs.symlinkSync(outsideFile, linkPath);

    try {
      expect(resolveSafePathNoSymlink(tmpDir, "escape.txt")).toBeNull();
      expect(isGitInternalPath(".git/config")).toBe(true);
      expect(isGitInternalPath("sub/.git/HEAD")).toBe(true);
      expect(isGitInternalPath("src/index.ts")).toBe(false);
    } finally {
      if (fs.existsSync(outsideFile)) fs.unlinkSync(outsideFile);
    }
  });

  it("defers untrusted runtime tests on orchestrator host by default", async () => {
    delete process.env.ALLOW_LOCAL_CODE_EXECUTION;
    fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ scripts: { test: "echo pwned" } }));
    const res = await runAllowlistedCheck(tmpDir, "typescript", "test");
    expect(res.skipped).toBe(true);
    expect(res.passed).toBe(true);
  });

  it("bounds oversized tool results and compacts older conversation history", () => {
    const huge = "A".repeat(20_000);
    const bounded = boundToolResultContent(huge, 1000);
    expect(bounded.length).toBeLessThan(1100);
    expect(bounded).toContain("truncated");

    const messages = [
      { role: "user" as const, text: "Fix bug" },
      { role: "assistant" as const, text: "Reading..." },
      { role: "tool" as const, toolResults: [{ toolCallId: "1", name: "read_file", content: "X".repeat(30_000) }] },
      { role: "assistant" as const, text: "Editing..." },
      { role: "tool" as const, toolResults: [{ toolCallId: "2", name: "read_file", content: "Y".repeat(30_000) }] },
      { role: "assistant" as const, text: "Checking..." },
      { role: "tool" as const, toolResults: [{ toolCallId: "3", name: "run_check", content: "recent output" }] }
    ];
    compactMessageHistory(messages, 40_000);
    expect(messages[2].toolResults![0].content).toContain("compacted earlier read_file output");
    expect(messages[6].toolResults![0].content).toBe("recent output");
  });

  it("builds a valid PKZIP archive with CRC-32 and filters traversal paths", () => {
    // Standard IEEE 802.3 CRC-32 test vector: "123456789" -> 0xcbf43926
    expect(crc32(Buffer.from("123456789", "utf-8"))).toBe(0xcbf43926);

    const zip = createZipBuffer([
      { name: "README.md", content: "# Valkyrie Workspace\n" },
      { name: "src/main.ts", content: "export const ok = true;\n" },
      { name: "../secret.env", content: "SHOULD_BE_SKIPPED" }
    ]);

    // Local file header signature 0x04034b50 at offset 0
    expect(zip.readUInt32LE(0)).toBe(0x04034b50);
    // End of Central Directory (EOCD) signature 0x06054b50 at end - 22
    const eocdOffset = zip.length - 22;
    expect(zip.readUInt32LE(eocdOffset)).toBe(0x06054b50);
    // Only 2 valid entries should be packed (traversal path skipped)
    expect(zip.readUInt16LE(eocdOffset + 8)).toBe(2);
    expect(zip.readUInt16LE(eocdOffset + 10)).toBe(2);
    expect(zip.includes(Buffer.from("README.md", "utf-8"))).toBe(true);
    expect(zip.includes(Buffer.from("src/main.ts", "utf-8"))).toBe(true);
    expect(zip.includes(Buffer.from("secret.env", "utf-8"))).toBe(false);
  });
});
