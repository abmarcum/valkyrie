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
import { normalizeModelId, resolveFailoverChain, selectModelForTier } from "../codegen/llm";
import {
  buildDeterministicDependabotYml,
  buildDeterministicEnvExample,
  isClearlyHeadlessBackend,
} from "../codegen/deterministic-generators";
import {
  detectSmokeStartCommand,
  parseEnvExampleDefaults,
  stripAnsi,
} from "../delivery/sandbox";
import { calculateLlmCost } from "../settings";
import { extractGithubRepoPath } from "../delivery/github-api";
import {
  buildPersonaSystemPrompt,
  formatEnterpriseSpecification,
  getLanguageGuardrails,
  PERSONAS,
  selectPersonaForFileRole,
} from "../personas";
import {
  auditEnvVars,
  computeRequirementTraceability,
  runAllQualityGates,
  scanStubsAndTodos,
  validateImportsAndManifests,
} from "../codegen/quality-gates";
import { verifySameOrigin } from "../rate-limit";
import { hashApiToken, signSessionToken, verifySessionToken } from "../auth";
import { rankKnowledgeDocs } from "../knowledge";
import { verifyGithubWebhookSignature } from "@/app/api/webhooks/github/route";
import { parseOpenApiEndpoints } from "@/components/OpenApiExplorer";
import { extractMermaidBlocks, sanitizeSvg } from "@/components/MermaidDiagram";
import crypto from "crypto";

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
  it("builds failover chain, routes 3 model tiers, honors overrides, and upgrades retired model IDs", () => {
    expect(selectModelForTier("anthropic", "claude-sonnet-5-6", "reasoning")).toBe("claude-opus-5-6");
    expect(selectModelForTier("anthropic", "claude-sonnet-5-6", "coding")).toBe("claude-sonnet-5-6");
    expect(selectModelForTier("anthropic", "claude-sonnet-5-6", "fast")).toBe("claude-haiku-5-5");
    expect(selectModelForTier("google", "gemini-4-neon", "reasoning")).toBe("gemini-4-carbon");
    expect(selectModelForTier("openai", "gpt-6.2-sol", "reasoning")).toBe("gpt-6.3-astra");
    expect(
      selectModelForTier("anthropic", "claude-sonnet-5-6", "fast", { modelOverride: "claude-fable-5-2" })
    ).toBe("claude-fable-5-2");
    expect(
      selectModelForTier("anthropic", "claude-sonnet-5-6", "reasoning", { disableTierRouting: true })
    ).toBe("claude-sonnet-5-6");
    expect(normalizeModelId("anthropic", "claude-sonnet-4-5-20250929")).toBe("claude-sonnet-5-6");
    expect(normalizeModelId("anthropic", "claude-3-5-haiku-20241022")).toBe("claude-haiku-5-5");

    const haikuCost = calculateLlmCost("anthropic", 1_000_000, 1_000_000, "claude-haiku-5-5").totalCost;
    const sonnetCost = calculateLlmCost("anthropic", 1_000_000, 1_000_000, "claude-sonnet-5-6").totalCost;
    const opusCost = calculateLlmCost("anthropic", 1_000_000, 1_000_000, "claude-opus-5-6").totalCost;
    expect(haikuCost).toBeCloseTo(0.6, 4);
    expect(sonnetCost).toBeCloseTo(12.0, 4);
    expect(opusCost).toBeCloseTo(24.0, 4);

    const chain = resolveFailoverChain({
      provider: "anthropic",
      model: "claude-sonnet-5-6",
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

describe("Security Hardening & Performance Checks", () => {
  it("caches derived AES-256-GCM vault key so repeated encrypt/decrypt stays fast", () => {
    // Prime cache once
    encryptSecret("warmup", "perf-seed");
    const start = performance.now();
    for (let i = 0; i < 50; i++) {
      const enc = encryptSecret(`secret-${i}`, "perf-seed");
      expect(decryptSecret(enc, "perf-seed")).toBe(`secret-${i}`);
    }
    const elapsedMs = performance.now() - start;
    expect(elapsedMs).toBeLessThan(200);
  });

  it("enforces same-origin CSRF checks on cookie-based mutations while allowing Bearer tokens", () => {
    const crossOriginPost = new Request("https://app.example.com/api/projects", {
      method: "POST",
      headers: {
        host: "app.example.com",
        origin: "https://evil.example.net",
      },
    });
    expect(verifySameOrigin(crossOriginPost)?.status).toBe(403);

    const sameOriginPost = new Request("https://app.example.com/api/projects", {
      method: "POST",
      headers: {
        host: "app.example.com",
        origin: "https://app.example.com",
      },
    });
    expect(verifySameOrigin(sameOriginPost)).toBeNull();

    const bearerPost = new Request("https://app.example.com/api/projects", {
      method: "POST",
      headers: {
        host: "app.example.com",
        origin: "https://evil.example.net",
        authorization: "Bearer some.jwt.token",
      },
    });
    expect(verifySameOrigin(bearerPost)).toBeNull();
  });

  it("pins HS256 on JWT verification and rejects alg:none tokens", () => {
    const token = signSessionToken({
      id: "u1",
      email: "dev@valkyrie.app",
      username: "dev",
      name: "Dev",
      role: "developer",
      tenantId: "acme-corp",
    });
    const verified = verifySessionToken(token);
    expect(verified?.id).toBe("u1");

    const algNoneHeader = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
    const payload = Buffer.from(JSON.stringify({ id: "admin", role: "admin" })).toString("base64url");
    expect(verifySessionToken(`${algNoneHeader}.${payload}.`)).toBeNull();
  });

  it("flags wildcard CORS with credentials, weak random tokens, and Anthropic secret keys", () => {
    const findings = runStaticSecurityScan([
      {
        path: "src/server.ts",
        content: [
          'const cfg = { origin: "*", credentials: true };',
          'const apiKey = "sk-ant-api03-1234567890abcdef";',
          "const sessionToken = Math.random().toString(36);",
        ].join("\n"),
      },
    ]);
    const rules = new Set(findings.map((f) => f.rule));
    expect(rules.has("CORS_WILDCARD_CREDENTIALS")).toBe(true);
    expect(rules.has("HARDCODED_SECRET")).toBe(true);
    expect(rules.has("WEAK_RANDOM_SECRET")).toBe(true);
  });
});

describe("Specialized Personas & Deterministic Quality Gates", () => {
  it("routes contract file roles to specialist personas and injects language guardrails + playbook", () => {
    expect(PERSONAS.length).toBeGreaterThanOrEqual(17);
    expect(selectPersonaForFileRole("schema")).toBe("db_engineer");
    expect(selectPersonaForFileRole("ui")).toBe("frontend_engineer");
    expect(selectPersonaForFileRole("test")).toBe("qa_engineer");
    expect(selectPersonaForFileRole("service")).toBe("developer_agent");

    expect(getLanguageGuardrails("go")).toContain("context.Context");

    const built = buildPersonaSystemPrompt("data_architect", {
      orgPlaybook: "All tables must include tenant_id and created_at.",
      upgradeReasoning: true,
      override: {
        personaId: "data_architect",
        customInstructions: "Use PostgreSQL 16 partitioning.",
        temperature: 0.05,
        modelTier: null,
        modelOverride: "claude-fable-5-2",
        enabled: true,
      },
    });
    expect(built.tier).toBe("reasoning");
    expect(built.modelOverride).toBe("claude-fable-5-2");
    expect(built.temperature).toBe(0.05);
    expect(built.systemPrompt).toContain("tenant_id");
    expect(built.systemPrompt).toContain("PostgreSQL 16 partitioning");
  });

  it("detects stubs, broken relative imports, missing package.json deps, and undocumented env vars", () => {
    const files = [
      {
        path: "package.json",
        content: JSON.stringify({ dependencies: { zod: "^3.24.0" } }),
      },
      {
        path: "src/index.ts",
        content: [
          'import { z } from "zod";',
          'import express from "express";',
          'import { missing } from "./doesNotExist";',
          "const key = process.env.STRIPE_WEBHOOK_SECRET;",
          "// TODO: finish billing handler",
          "export const ok = Boolean(z && express && missing && key);",
        ].join("\n"),
      },
      {
        path: ".env.example",
        content: "DATABASE_URL=postgres://localhost/app\n",
      },
    ];

    const stubs = scanStubsAndTodos(files);
    expect(stubs.length).toBe(1);

    const impFindings = validateImportsAndManifests(files, "typescript");
    expect(impFindings.some((f) => f.category === "import")).toBe(true);
    expect(impFindings.some((f) => f.category === "manifest" && f.message.includes("express"))).toBe(true);

    const envAudit = auditEnvVars(files);
    expect(envAudit.undocumentedVars).toContain("STRIPE_WEBHOOK_SECRET");

    const report = runAllQualityGates(files, "typescript");
    expect(report.status).toBe("fail");
    expect(report.stubCount).toBe(1);
    expect(report.importIssueCount).toBe(1);
    expect(report.manifestIssueCount).toBe(1);
  });

  it("computes PRD FR-*/SEC-* requirement traceability across contract, code, and tests", () => {
    const files = [
      {
        path: "docs/prd.md",
        content: "- FR-001: Create invoice\n- FR-002: Refund invoice\n- SEC-001: Enforce JWT RBAC\n",
      },
      {
        path: "docs/contract.json",
        content: JSON.stringify({
          files: [{ path: "src/invoices.ts", satisfies: ["FR-001", "SEC-001"] }],
        }),
      },
      {
        path: "src/invoices.ts",
        content: "// Implements FR-001 and SEC-001\nexport function createInvoice() {}\n",
      },
      {
        path: "src/invoices.test.ts",
        content: "// Verifies FR-001\n",
      },
    ];

    const trace = computeRequirementTraceability(files);
    expect(trace.totalRequirements).toBe(3);
    expect(trace.coveredInContract).toBe(2);
    expect(trace.coveredInCode).toBe(2);
    expect(trace.coveredInTests).toBe(1);
    expect(trace.missingIds).toEqual(["FR-002"]);
    expect(trace.coveragePct).toBe(67);
  });
});

describe("25 Personas, Knowledge RAG, Webhooks, OpenAPI & Mermaid Extractors", () => {
  it("registers all 25 unique enterprise personas", () => {
    const ids = new Set(PERSONAS.map((p) => p.id));
    expect(PERSONAS.length).toBe(25);
    expect(ids.size).toBe(25);
    expect(ids.has("red_team_pentester")).toBe(true);
    expect(ids.has("performance_engineer")).toBe(true);
    expect(ids.has("migration_engineer")).toBe(true);
    expect(ids.has("ai_systems_engineer")).toBe(true);
    expect(ids.has("a11y_i18n_specialist")).toBe(true);
    expect(ids.has("supply_chain_auditor")).toBe(true);
    expect(ids.has("incident_runbook_author")).toBe(true);
    expect(ids.has("event_integration_architect")).toBe(true);
  });

  it("ranks relevant Enterprise Knowledge Base documents by BM25 score", () => {
    const docs = [
      {
        id: "d1",
        title: "Acme Go Auth SDK",
        category: "sdk",
        tags: "go, jwt, rbac",
        content: "Use acme/auth middleware for JWT bearer token verification in Go services.",
      },
      {
        id: "d2",
        title: "Frontend Tailwind Tokens",
        category: "template",
        tags: "react, css",
        content: "Button colors and typography spacing rules.",
      },
    ];
    const ranked = rankKnowledgeDocs("Build a Go service with JWT RBAC auth", docs, 2);
    expect(ranked[0]?.id).toBe("d1");
    expect(ranked[0]?.score).toBeGreaterThan(0);
  });

  it("verifies GitHub HMAC-SHA256 webhook signatures in constant time", () => {
    const body = JSON.stringify({ action: "completed" });
    const secret = "whsec_test_secret";
    const validSig =
      "sha256=" + crypto.createHmac("sha256", secret).update(body, "utf-8").digest("hex");
    expect(verifyGithubWebhookSignature(body, validSig, secret)).toBe(true);
    expect(verifyGithubWebhookSignature(body, "sha256=deadbeef", secret)).toBe(false);
    expect(verifyGithubWebhookSignature(body, null, secret)).toBe(false);
  });

  it("parses OpenAPI 3.1 endpoints, extracts Mermaid blocks, and hashes API tokens", () => {
    const yaml = `openapi: 3.1.0
info:
  title: Treasury API
  version: 1.0.0
paths:
  /v1/invoices:
    get:
      summary: List tenant invoices
    post:
      summary: Create idempotent invoice
`;
    const parsed = parseOpenApiEndpoints(yaml);
    expect(parsed.title).toBe("Treasury API");
    expect(parsed.endpoints).toHaveLength(2);
    expect(parsed.endpoints[0]).toMatchObject({ method: "GET", path: "/v1/invoices" });

    const md = "# Arch\n```mermaid\nflowchart TD\n  A --> B\n```\n";
    expect(extractMermaidBlocks(md)).toHaveLength(1);
    expect(hashApiToken("vk_live_abc")).toHaveLength(64);

    const maliciousSvg =
      '<svg onload="alert(1)"><script>evil()</script><foreignObject><div>x</div></foreignObject><a xlink:href="javascript:alert(2)">go</a><rect width="10" height="10"/></svg>';
    const cleanSvg = sanitizeSvg(maliciousSvg);
    expect(cleanSvg).not.toContain("<script>");
    expect(cleanSvg).not.toContain("<foreignObject>");
    expect(cleanSvg).not.toContain("onload=");
    expect(cleanSvg).not.toContain("javascript:");
    expect(cleanSvg).toContain("<rect");
  });

  it("generates .env.example, dependabot.yml, and headless backend detection deterministically", () => {
    const env = buildDeterministicEnvExample(["DATABASE_URL", "JWT_SECRET", "PORT"]);
    expect(env.addedVars).toEqual(["DATABASE_URL", "JWT_SECRET", "PORT"]);
    expect(env.content).toContain("DATABASE_URL=postgresql://");
    expect(env.content).toContain("PORT=8080");

    const appended = buildDeterministicEnvExample(["PORT", "REDIS_URL"], env.content);
    expect(appended.addedVars).toEqual(["REDIS_URL"]);
    expect(appended.content).toContain("REDIS_URL=redis://");

    const dep = buildDeterministicDependabotYml("python");
    expect(dep).toContain('package-ecosystem: "pip"');
    expect(dep).toContain('package-ecosystem: "github-actions"');

    expect(isClearlyHeadlessBackend("Build a multi-tenant invoicing REST API with PostgreSQL")).toBe(true);
    expect(isClearlyHeadlessBackend("Build a React dashboard portal with REST API")).toBe(false);
  });

  it("strips ANSI codes, detects HTTP smoke commands, and parses .env.example defaults", () => {
    expect(stripAnsi("\x1b[31mFAIL\x1b[39m tests/api.test.ts")).toBe("FAIL tests/api.test.ts");

    const tsStart = detectSmokeStartCommand("typescript", [
      {
        path: "package.json",
        content: JSON.stringify({ scripts: { build: "tsc", start: "node dist/index.js" } }),
      },
      { path: "src/index.ts", content: "server.listen(process.env.PORT);" },
    ]);
    expect(tsStart).toContain("npm run start");

    const pyStart = detectSmokeStartCommand("python", [
      { path: "docintel/app.py", content: "from fastapi import FastAPI\napp = FastAPI()\n" },
    ]);
    expect(pyStart).toContain("uvicorn docintel.app:app");

    const libStart = detectSmokeStartCommand("typescript", [
      { path: "src/math.ts", content: "export const add = (a: number, b: number) => a + b;" },
    ]);
    expect(libStart).toBeNull();

    const env = parseEnvExampleDefaults([
      { path: ".env.example", content: "PORT=9999\nCUSTOM_FLAG=enabled\nEMPTY_KEY=\n" },
    ]);
    expect(env.PORT).toBe("38123");
    expect(env.CUSTOM_FLAG).toBe("enabled");
    expect(env.EMPTY_KEY).toBe("smoke-test-value");

    const failCard = buildVerificationScorecard([], {
      buildStatus: "pass",
      testStatus: "pass",
      smokeStatus: "fail",
      smokeSummary: "HTTP smoke failed: Server crashed on startup",
    });
    expect(failCard.overallStatus).toBe("fail");
    expect(failCard.smoke?.status).toBe("fail");
  });
});
