import { describe, it, expect, beforeEach } from "vitest";
import {
  getUserSession,
  sanitizeExternalUrl,
  sanitizeMarkdownHref,
  generateSecureRandomHex
} from "../lib/auth";

function makeJwt(payload: Record<string, unknown>): string {
  const encode = (obj: unknown) =>
    btoa(JSON.stringify(obj)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode(payload)}.signature`;
}

describe("Web Auth & URL Sanitization Helpers", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("decodes valid non-expired base64url JWTs", () => {
    const token = makeJwt({
      username: "admin_user",
      role: "admin",
      tenantId: "acme-corp",
      exp: Math.floor(Date.now() / 1000) + 3600
    });
    localStorage.setItem("token", token);
    expect(getUserSession()).toEqual({
      username: "admin_user",
      role: "admin",
      tenantId: "acme-corp"
    });
  });

  it("rejects and clears expired JWTs", () => {
    const token = makeJwt({
      username: "expired_user",
      role: "developer",
      tenantId: "acme-corp",
      exp: Math.floor(Date.now() / 1000) - 60
    });
    localStorage.setItem("token", token);
    expect(getUserSession()).toBeNull();
    expect(localStorage.getItem("token")).toBeNull();
  });

  it("sanitizes external and markdown URLs to prevent XSS", () => {
    expect(sanitizeExternalUrl("https://github.com/acme/repo")).toBe("https://github.com/acme/repo");
    expect(sanitizeExternalUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeExternalUrl("data:text/html,<script>alert(1)</script>")).toBeNull();

    expect(sanitizeMarkdownHref("/docs/prd.md")).toBe("/docs/prd.md");
    expect(sanitizeMarkdownHref("#overview")).toBe("#overview");
    expect(sanitizeMarkdownHref("//evil.com/phish")).toBeNull();
    expect(sanitizeMarkdownHref("javascript:alert(1)")).toBeNull();
  });

  it("generates cryptographically random hex strings of requested byte length", () => {
    const hex = generateSecureRandomHex(16);
    expect(hex).toMatch(/^[a-f0-9]{32}$/);
  });
});
