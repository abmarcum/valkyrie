import { describe, expect, it } from "vitest";
import {
  encryptSecret,
  decryptSecret,
  isEncryptedSecret,
  hashPassword,
  verifyPassword,
  maskApiKey,
  safeCompareSecret,
} from "../crypto";
import {
  isValidProjectId,
  isValidFilePath,
  normalizeVirtualPath,
  extractJsonBlock,
} from "../codegen/path-safety";
import {
  parseArchitectureContract,
  buildTopologicalWaves,
  buildDependencyContext,
  extractPublicSignatures,
  buildDeterministicScaffolds,
  stripCodeFences,
} from "../codegen/contracts";
import { computeUnifiedDiff } from "../codegen/diff";
import { createZipBuffer, crc32 } from "../codegen/zip";
import {
  runStaticSecurityScan,
  buildVerificationScorecard,
  checkBudgetGuard,
} from "../codegen/security-scan";
import { resolveFailoverChain, selectModelForTier } from "../codegen/llm";
import { extractGithubRepoPath } from "../delivery/github-api";
import { formatEnterpriseSpecification } from "../personas";

describe("Security Vault & Crypto", () => {
  it("encrypts and decrypts secrets using AES-256-GCM", () => {
    const secret = "sk-ant-api03-very-secret-key";
    const encrypted = encryptSecret(secret, "unit-test-seed");
    expect(encrypted).not.toBe(secret);
    expect(isEncryptedSecret(encrypted)).toBe(true);
    expect(decryptSecret(encrypted, "unit-test-seed")).toBe(secret);
    // Idempotent re-encryption
    expect(encryptSecret(encrypted, "unit-test-seed")).toBe(encrypted);
  });

  it("hashes and verifies passwords with scrypt", () => {
    const hash = hashPassword("EnterprisePass!2026");
    expect(hash.startsWith("scrypt:v1:")).toBe(true);
    expect(verifyPassword("EnterprisePass!2026", hash)).toBe(true);
    expect(verifyPassword("WrongPassword", hash)).toBe(false);
  });

  it("masks API keys and compares secrets in constant time", () => {
    expect(maskApiKey("sk-ant-1234567890abcd")).toBe("sk-a...abcd");
    expect(safeCompareSecret("alpha", "alpha")).toBe(true);
    expect(safeCompareSecret("alpha", "beta")).toBe(false);
  });
});

describe("Virtual Path Safety", () => {
  it("validates project IDs and rejects traversal or git internal paths", () => {
    expect(isValidProjectId("proj_123-abc")).toBe(true);
    expect(isValidProjectId("../evil")).toBe(false);
    expect(isValidFilePath("src/services/billing.ts")).toBe(true);
    expect(isValidFilePath(".github/workflows/ci.yml")).toBe(true);
    expect(isValidFilePath("../../etc/passwd")).toBe(false);
    expect(isValidFilePath(".git/config")).toBe(false);
    expect(isValidFilePath("main.go/nested.go")).toBe(false);
    expect(normalizeVirtualPath("./src\\index.ts")).toBe("src/index.ts");
  });

  it("extracts JSON blocks cleanly from fenced markdown", () => {
    const raw = '```json\n{\n  // comment\n  "moduleName": "ledger",\n  "files": [],\n}\n```';
    const parsed = JSON.parse(extractJsonBlock(raw));
    expect(parsed.moduleName).toBe("ledger");
  });
});

describe("Contract-First DAG Synthesis", () => {
  it("parses architecture contracts and schedules cycle-safe topological waves", () => {
    const raw = JSON.stringify({
      moduleName: "treasury-core",
      sharedContracts: "Package treasury; POST /v1/transfers",
      files: [
        { path: "go.mod", description: "Go module", role: "config", dependsOn: [], exports: [] },
        { path: "pkg/models/ledger.go", description: "Models", role: "types", dependsOn: ["go.mod"], exports: ["Entry"] },
        { path: "pkg/service/ledger.go", description: "Service", role: "service", dependsOn: ["pkg/models/ledger.go"], exports: ["PostEntry"] },
        { path: "pkg/service/ledger_test.go", description: "Tests", role: "test", dependsOn: ["pkg/service/ledger.go"], exports: [] },
      ],
    });

    const contract = parseArchitectureContract(raw, "go", "Treasury Core", 12);
    expect(contract.moduleName).toBe("treasury-core");
    expect(contract.files).toHaveLength(4);

    const waves = buildTopologicalWaves(contract.files);
    expect(waves.length).toBe(4);
    expect(waves[0].map((f) => f.path)).toEqual(["go.mod"]);
    expect(waves[1].map((f) => f.path)).toEqual(["pkg/models/ledger.go"]);
    expect(waves[2].map((f) => f.path)).toEqual(["pkg/service/ledger.go"]);
    expect(waves[3].map((f) => f.path)).toEqual(["pkg/service/ledger_test.go"]);
  });

  it("breaks circular dependencies deterministically", () => {
    const waves = buildTopologicalWaves([
      { path: "src/a.ts", description: "A", role: "service", dependsOn: ["src/b.ts"], exports: [] },
      { path: "src/b.ts", description: "B", role: "service", dependsOn: ["src/a.ts"], exports: [] },
    ]);
    const scheduled = waves.flat().map((f) => f.path);
    expect(scheduled.sort()).toEqual(["src/a.ts", "src/b.ts"]);
  });

  it("extracts public signatures, dependency context, and deterministic scaffolds", () => {
    const tsCode = `
export interface Invoice {
  id: string;
  amountCents: number;
}
export function createInvoice(input: Invoice): Invoice {
  return input;
}
`;
    const sigs = extractPublicSignatures("src/types/invoice.ts", tsCode);
    expect(sigs).toContain("export interface Invoice");

    const fileMap = new Map<string, string>([["src/types/invoice.ts", tsCode]]);
    const ctx = buildDependencyContext(
      { path: "src/service.ts", description: "svc", role: "service", dependsOn: ["src/types/invoice.ts"], exports: [] },
      fileMap
    );
    expect(ctx).toContain("DIRECT DEPENDENCY: src/types/invoice.ts");

    const scaffolds = buildDeterministicScaffolds("typescript", new Set());
    expect(scaffolds.map((s) => s.path)).toContain("tsconfig.json");
    expect(scaffolds.map((s) => s.path)).toContain(".gitignore");
    expect(stripCodeFences("```ts\nconst x = 1;\n```")).toBe("const x = 1;\n");
  });
});

describe("Diff, ZIP, OWASP Scanner & Budget Guards", () => {
  it("generates accurate unified diffs", () => {
    const diff = computeUnifiedDiff("line1\nline2\n", "line1\nline2_updated\nline3\n", "src/app.ts");
    expect(diff.additions).toBe(2);
    expect(diff.deletions).toBe(1);
    expect(diff.unifiedDiff).toContain("--- a/src/app.ts");
    expect(diff.unifiedDiff).toContain("+line2_updated");
  });

  it("builds valid PKZIP buffers with IEEE CRC-32", () => {
    expect(crc32(Buffer.from("123456789"))).toBe(0xcbf43926);
    const zip = createZipBuffer([
      { name: "README.md", content: "# Valkyrie\n" },
      { name: "src/index.ts", content: "export const ok = true;\n" },
    ]);
    // PKZIP local file header signature 0x50 0x4b 0x03 0x04
    expect(zip.subarray(0, 4).toString("hex")).toBe("504b0304");
    expect(zip.length).toBeGreaterThan(80);
  });

  it("detects OWASP high-severity findings and builds verification scorecard", () => {
    const files = [
      { path: "src/db.ts", content: 'const q = "SELECT * FROM users WHERE id = " + userId;\n' },
      { path: "src/safe.ts", content: "export const ok = true;\n" },
    ];
    const findings = runStaticSecurityScan(files);
    expect(findings.length).toBeGreaterThan(0);
    expect(findings[0].rule).toBe("SQL_INJECTION_FORMAT");

    const card = buildVerificationScorecard(files);
    expect(card.security.status).toBe("fail");
    expect(card.overallStatus).toBe("fail");
  });

  it("enforces per-run and monthly tenant USD spend budgets", () => {
    expect(checkBudgetGuard({ currentRunCostUsd: 2.0, runBudgetUsd: 5.0 }).allowed).toBe(true);
    expect(checkBudgetGuard({ currentRunCostUsd: 5.1, runBudgetUsd: 5.0 }).allowed).toBe(false);
    expect(
      checkBudgetGuard({ currentRunCostUsd: 1.0, runBudgetUsd: 5.0, tenantMonthlySpendUsd: 300, tenantMonthlyBudgetUsd: 250 }).allowed
    ).toBe(false);
  });
});

describe("LLM Failover, GitHub Path Parser & Enterprise Architecture Formatter", () => {
  it("builds failover chain and routes fast tier models", () => {
    expect(selectModelForTier("anthropic", "claude-sonnet-4-5-20250929", "fast")).toBe("claude-3-5-haiku-20241022");
    const chain = resolveFailoverChain({
      provider: "anthropic",
      model: "claude-sonnet-4-5-20250929",
      anthropicApiKey: "sk-ant-test",
      googleApiKey: "AIza-test",
      fallbackProviders: ["google", "openai"],
    });
    expect(chain.map((c) => c.provider)).toEqual(["anthropic", "google"]);
  });

  it("parses GitHub repository paths safely", () => {
    expect(extractGithubRepoPath("https://github.com/acme/treasury.git")).toBe("acme/treasury");
    expect(extractGithubRepoPath("https://evil.com/acme/treasury")).toBeNull();
    expect(extractGithubRepoPath("https://github.com/acme/../secret")).toBeNull();
  });

  it("formats Enterprise Architecture specs including compliance and attached docs", () => {
    const spec = formatEnterpriseSpecification({
      projectName: "Treasury Core",
      inputMode: "enterprise_architecture",
      description: "Settlement engine",
      language: "go",
      cloud: "aws",
      dbPlatform: "postgresql",
      projectScope: "large",
      architectureInput: {
        architectureStyle: "hexagonal",
        complianceFrameworks: ["SOC2", "PCI-DSS"],
        boundedContexts: "Ledger, Settlement",
        attachedDocs: [{ name: "openapi.yaml", content: "openapi: 3.1.0" }],
      },
    });
    expect(spec).toContain("SOC2, PCI-DSS");
    expect(spec).toContain("hexagonal");
    expect(spec).toContain("openapi.yaml");
  });
});
