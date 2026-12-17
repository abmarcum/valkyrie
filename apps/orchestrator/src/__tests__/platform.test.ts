import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import {
  encryptSecret,
  decryptSecret,
  isEncryptedSecret,
  hashPassword,
  verifyPassword,
  parseCookieHeader,
  buildSessionCookie
} from "../platform/securityVault";
import {
  computeUnifiedDiff,
  recordFileChange,
  loadFileHistory
} from "../platform/diffTracker";
import {
  saveCheckpoint,
  loadCheckpoint,
  checkBudgetGuard,
  buildVerificationScorecard
} from "../platform/checkpointStore";
import {
  isValidImportRepoUrl,
  detectWorkspaceLanguage,
  indexWorkspaceSignatures
} from "../platform/repoImporter";
import { resolveFailoverChain } from "../codegen/llmClient";
import { applySurgicalEdit } from "../codegen/sandboxTools";

describe("Platform V2: Security Vault (AES-256-GCM & Scrypt Auth)", () => {
  it("encrypts and decrypts secrets round-trip, detects tampering, and stays backward-compatible with plaintext", () => {
    const plain = "sk-ant-test-secret-9999";
    const enc = encryptSecret(plain, "unit-test-vault-seed");
    expect(isEncryptedSecret(enc)).toBe(true);
    expect(enc).not.toContain(plain);
    expect(decryptSecret(enc, "unit-test-vault-seed")).toBe(plain);

    // Idempotent re-encryption
    expect(encryptSecret(enc, "unit-test-vault-seed")).toBe(enc);

    // Backward-compatible legacy plaintext pass-through
    expect(decryptSecret("legacy-plain-key", "unit-test-vault-seed")).toBe("legacy-plain-key");

    // Wrong key / tampered ciphertext must throw
    expect(() => decryptSecret(enc, "wrong-seed")).toThrow();
  });

  it("hashes and verifies passwords via scrypt and parses session cookies", () => {
    const hash = hashPassword("ValkyrieS3cure!");
    expect(hash.startsWith("scrypt:v1:")).toBe(true);
    expect(verifyPassword("ValkyrieS3cure!", hash)).toBe(true);
    expect(verifyPassword("WrongPassword!", hash)).toBe(false);
    expect(verifyPassword("ValkyrieS3cure!", null)).toBe(false);

    const cookie = buildSessionCookie("jwt.token.val", 3600);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    const parsed = parseCookieHeader("foo=bar; valkyrie_session=jwt.token.val");
    expect(parsed.valkyrie_session).toBe("jwt.token.val");
    expect(parsed.foo).toBe("bar");
  });
});

describe("Platform V2: Diff Tracker, Checkpoints, Budgets & Failover", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "valkyrie-platform-test-"));
  });

  afterEach(() => {
    if (fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("computes unified diffs and automatically records surgical edit history", () => {
    const diff = computeUnifiedDiff("line1\noldLine\nline3\n", "line1\nnewLine\nline3\n", "src/app.ts");
    expect(diff.additions).toBe(1);
    expect(diff.deletions).toBe(1);
    expect(diff.unifiedDiff).toContain("-oldLine");
    expect(diff.unifiedDiff).toContain("+newLine");

    const file = path.join(tmpDir, "calc.ts");
    fs.writeFileSync(file, "export const mul = (a: number, b: number) => a + b;\n", "utf-8");
    const editRes = applySurgicalEdit(tmpDir, "calc.ts", "a + b", "a * b", "Iteration Agent");
    expect(editRes.isError).toBe(false);

    const history = loadFileHistory(tmpDir, "calc.ts");
    expect(history.length).toBe(1);
    expect(history[0].agent).toBe("Iteration Agent");
    expect(history[0].unifiedDiff).toContain("+export const mul = (a: number, b: number) => a * b;");

    // No-op change should not record duplicate history
    expect(recordFileChange(tmpDir, { filePath: "calc.ts", agent: "User", before: "same", after: "same" })).toBeNull();
  });

  it("saves/loads wave checkpoints, enforces budget caps, and builds verification scorecards", () => {
    saveCheckpoint(tmpDir, {
      phase: "GENERATING",
      completedWaves: [0, 1],
      completedFiles: ["go.mod", "pkg/model.go"],
      language: "go",
      cloud: "AWS",
      updatedAt: new Date().toISOString()
    });
    const cp = loadCheckpoint(tmpDir);
    expect(cp).not.toBeNull();
    expect(cp?.completedWaves).toEqual([0, 1]);

    // Budget guards
    expect(checkBudgetGuard({ currentRunCostUsd: 2.0, runBudgetUsd: 5.0 }).allowed).toBe(true);
    expect(checkBudgetGuard({ currentRunCostUsd: 5.2, runBudgetUsd: 5.0 }).allowed).toBe(false);
    expect(
      checkBudgetGuard({
        currentRunCostUsd: 1.0,
        runBudgetUsd: 10.0,
        tenantMonthlySpendUsd: 105.0,
        tenantMonthlyBudgetUsd: 100.0
      }).allowed
    ).toBe(false);

    // Verification scorecard
    fs.writeFileSync(path.join(tmpDir, "safe.ts"), "export const ok = 1;\n", "utf-8");
    const cleanCard = buildVerificationScorecard(tmpDir, { buildStatus: "pass", testStatus: "pass" });
    expect(cleanCard.overallStatus).toBe("pass");
    expect(cleanCard.security.highCount).toBe(0);

    fs.writeFileSync(path.join(tmpDir, "bad.ts"), "eval(userInput);\n", "utf-8");
    const failCard = buildVerificationScorecard(tmpDir, { buildStatus: "pass", testStatus: "pass" });
    expect(failCard.overallStatus).toBe("fail");
    expect(failCard.security.highCount).toBeGreaterThanOrEqual(1);
  });

  it("validates brownfield import URLs, detects language, indexes signatures, and resolves LLM failover chains", () => {
    expect(isValidImportRepoUrl("https://github.com/acme/billing-service")).toBe(true);
    expect(isValidImportRepoUrl("https://github.com/acme/billing-service.git")).toBe(true);
    expect(isValidImportRepoUrl("http://127.0.0.1/evil/repo")).toBe(false);
    expect(isValidImportRepoUrl("https://169.254.169.254/latest/meta-data")).toBe(false);
    expect(isValidImportRepoUrl("file:///etc/passwd")).toBe(false);

    fs.writeFileSync(path.join(tmpDir, "go.mod"), "module billing\n\ngo 1.23\n", "utf-8");
    fs.writeFileSync(path.join(tmpDir, "main.go"), "package main\nfunc StartServer() {}\n", "utf-8");
    expect(detectWorkspaceLanguage(tmpDir)).toBe("go");
    const indexed = indexWorkspaceSignatures(tmpDir);
    expect(indexed.fileCount).toBe(2);
    expect(indexed.digest).toContain("func StartServer");

    const chain = resolveFailoverChain({
      provider: "anthropic",
      model: "claude-sonnet-5",
      anthropicApiKey: "sk-ant-1",
      googleApiKey: "AIza-1",
      openaiApiKey: "",
      fallbackProviders: ["google", "openai", "anthropic"]
    });
    expect(chain.map((c) => c.provider)).toEqual(["anthropic", "google"]);
  });
});
