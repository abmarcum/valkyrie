export interface UserSession {
  username: string;
  role: string;
  tenantId: string;
}

function decodeBase64Url(input: string): string {
  let base64 = input.replace(/-/g, "+").replace(/_/g, "/");
  const pad = base64.length % 4;
  if (pad) {
    base64 += "=".repeat(4 - pad);
  }
  return atob(base64);
}

export function getUserSession(): UserSession | null {
  if (typeof window === "undefined") return null;
  const token = localStorage.getItem("token");
  if (!token) return null;

  try {
    const parts = token.split(".");
    if (parts.length !== 3) {
      localStorage.removeItem("token");
      return null;
    }
    const payload = JSON.parse(decodeBase64Url(parts[1]));
    if (typeof payload.exp === "number" && payload.exp * 1000 <= Date.now()) {
      localStorage.removeItem("token");
      return null;
    }
    if (!payload.username || !payload.role) {
      return null;
    }
    return {
      username: String(payload.username),
      role: String(payload.role),
      tenantId: String(payload.tenantId || "")
    };
  } catch {
    return null;
  }
}

export function sanitizeExternalUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function sanitizeMarkdownHref(rawHref: string): string | null {
  const trimmed = rawHref.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/") || trimmed.startsWith("#")) {
    // Disallow protocol-relative URLs like //evil.com
    if (trimmed.startsWith("//")) return null;
    return trimmed;
  }
  return sanitizeExternalUrl(trimmed);
}

export function generateSecureRandomHex(byteLength: number = 16): string {
  const bytes = new Uint8Array(byteLength);
  if (typeof globalThis !== "undefined" && globalThis.crypto && typeof globalThis.crypto.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < byteLength; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
