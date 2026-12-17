import { describe, it, expect } from "vitest";
import path from "path";
import {
  isValidProjectId,
  resolveSafePath,
  safeCompareSecret,
  maskApiKey,
  validateOllamaUrl,
  validateRedirectUri,
  extractGithubRepoPath,
  hashCacheKey,
  isValidFilePath,
  createRateLimiter
} from "../index";

describe("Orchestrator Security & Optimization Helpers", () => {
  describe("isValidProjectId", () => {
    it("accepts valid alphanumeric, underscore, and hyphen IDs", () => {
      expect(isValidProjectId("proj-12345_abc")).toBe(true);
      expect(isValidProjectId("my_app")).toBe(true);
    });

    it("rejects traversal, spaces, empty strings, and overly long IDs", () => {
      expect(isValidProjectId("../etc")).toBe(false);
      expect(isValidProjectId("proj/sub")).toBe(false);
      expect(isValidProjectId("")).toBe(false);
      expect(isValidProjectId("a".repeat(129))).toBe(false);
      expect(isValidProjectId(null)).toBe(false);
    });
  });

  describe("resolveSafePath", () => {
    const baseDir = path.resolve("/tmp/valkyrie-test-base/proj-1");

    it("resolves nested relative paths inside baseDir", () => {
      const resolved = resolveSafePath(baseDir, "src/index.ts");
      expect(resolved).toBe(path.join(baseDir, "src", "index.ts"));
    });

    it("blocks parent traversal, sibling prefix bypass, root equality, and null bytes", () => {
      expect(resolveSafePath(baseDir, "../proj-10/secret.txt")).toBeNull();
      expect(resolveSafePath(baseDir, "../../etc/passwd")).toBeNull();
      expect(resolveSafePath(baseDir, ".")).toBeNull();
      expect(resolveSafePath(baseDir, "src/file\0.ts")).toBeNull();
    });
  });

  describe("safeCompareSecret", () => {
    it("returns true for identical secrets and false for mismatched or empty secrets", () => {
      expect(safeCompareSecret("super-secret-value", "super-secret-value")).toBe(true);
      expect(safeCompareSecret("super-secret-value", "wrong")).toBe(false);
      expect(safeCompareSecret("", "")).toBe(false);
    });
  });

  describe("maskApiKey", () => {
    it("masks long and short keys without exposing raw secrets", () => {
      expect(maskApiKey("")).toBe("");
      expect(maskApiKey("short")).toBe("********");
      expect(maskApiKey("sk-ant-1234567890abcd")).toBe("sk-a...abcd");
    });
  });

  describe("validateOllamaUrl", () => {
    it("allows valid http/https endpoints", () => {
      expect(validateOllamaUrl("http://localhost:11434")).toBe(true);
      expect(validateOllamaUrl("https://ollama.internal.example.com")).toBe(true);
    });

    it("rejects non-http schemes and cloud metadata endpoints", () => {
      expect(validateOllamaUrl("file:///etc/passwd")).toBe(false);
      expect(validateOllamaUrl("http://169.254.169.254/latest/meta-data")).toBe(false);
      expect(validateOllamaUrl("http://metadata.google.internal/computeMetadata/v1")).toBe(false);
      expect(validateOllamaUrl("not-a-url")).toBe(false);
    });
  });

  describe("validateRedirectUri", () => {
    it("allows configured origins and rejects arbitrary external domains or javascript URIs", () => {
      expect(validateRedirectUri("https://app.valkyrie.io/oauth/callback", ["https://app.valkyrie.io"])).toBe(true);
      expect(validateRedirectUri("https://evil.com/oauth/callback", ["https://app.valkyrie.io"])).toBe(false);
      expect(validateRedirectUri("javascript:alert(1)", true)).toBe(false);
      expect(validateRedirectUri("https://evil.com/steal", true)).toBe(false);
      expect(validateRedirectUri("http://localhost:3000/oauth/callback", true)).toBe(true);
    });
  });

  describe("extractGithubRepoPath", () => {
    it("extracts valid owner/repo pairs and rejects injection attempts", () => {
      expect(extractGithubRepoPath("https://github.com/acme/billing.git")).toBe("acme/billing");
      expect(extractGithubRepoPath("acme/billing")).toBe("acme/billing");
      expect(extractGithubRepoPath("https://github.com/acme/billing/../../admin")).toBeNull();
      expect(extractGithubRepoPath("https://github.com/acme/billing?foo=bar")).toBeNull();
    });
  });

  describe("hashCacheKey", () => {
    it("produces a fixed 64-character SHA-256 hex digest regardless of prompt size", () => {
      const hash = hashCacheKey("anthropic", "claude-sonnet-5", "sys", "x".repeat(50000));
      expect(hash).toMatch(/^[a-f0-9]{64}$/);
    });
  });

  describe("isValidFilePath hardening", () => {
    it("rejects absolute paths, drive letters, and null bytes", () => {
      expect(isValidFilePath("/etc/passwd.txt")).toBe(false);
      expect(isValidFilePath("\\windows\\system32\\config.ini")).toBe(false);
      expect(isValidFilePath("C:\\app\\main.go")).toBe(false);
      expect(isValidFilePath("src/index.ts\0.png")).toBe(false);
    });
  });

  describe("createRateLimiter", () => {
    it("allows requests within window, blocks excess, and resets after window elapses", () => {
      const limiter = createRateLimiter(2, 1000);
      expect(limiter.check("ip:1.2.3.4", 1000).allowed).toBe(true);
      expect(limiter.check("ip:1.2.3.4", 1100).allowed).toBe(true);
      const blocked = limiter.check("ip:1.2.3.4", 1200);
      expect(blocked.allowed).toBe(false);
      expect(blocked.retryAfterSec).toBeGreaterThanOrEqual(1);
      expect(limiter.check("ip:1.2.3.4", 2100).allowed).toBe(true);
    });
  });
});
