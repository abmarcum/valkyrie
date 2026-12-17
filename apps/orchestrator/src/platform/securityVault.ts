import crypto from "crypto";

const ENC_PREFIX = "enc:v1:";
const SCRYPT_PREFIX = "scrypt:v1:";
const KEY_SALT = "valkyrie-vault-aes256gcm-v1";

function deriveVaultKey(secretSeed?: string): Buffer {
  const material =
    secretSeed ||
    process.env.VALKYRIE_ENCRYPTION_KEY ||
    process.env.JWT_SECRET ||
    "valkyrie_dev_vault_key_change_in_production";
  return crypto.scryptSync(material, KEY_SALT, 32);
}

/**
 * Encrypts a sensitive secret string (e.g. LLM API key) using AES-256-GCM.
 * Returns empty string for empty input and passes already-encrypted values through idempotently.
 */
export function encryptSecret(plaintext: string, secretSeed?: string): string {
  if (!plaintext) return "";
  if (plaintext.startsWith(ENC_PREFIX)) return plaintext;

  const key = deriveVaultKey(secretSeed);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf-8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString("base64")}:${authTag.toString("base64")}:${encrypted.toString("base64")}`;
}

/**
 * Decrypts an AES-256-GCM secret string.
 * Backward-compatible: legacy plaintext values without the enc:v1: prefix are returned as-is.
 */
export function decryptSecret(stored: string, secretSeed?: string): string {
  if (!stored) return "";
  if (!stored.startsWith(ENC_PREFIX)) return stored;

  const parts = stored.slice(ENC_PREFIX.length).split(":");
  if (parts.length !== 3) {
    throw new Error("Invalid encrypted secret format");
  }
  const [ivB64, tagB64, dataB64] = parts;
  const key = deriveVaultKey(secretSeed);
  const iv = Buffer.from(ivB64, "base64");
  const authTag = Buffer.from(tagB64, "base64");
  const ciphertext = Buffer.from(dataB64, "base64");

  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString("utf-8");
}

export function isEncryptedSecret(value: string): boolean {
  return typeof value === "string" && value.startsWith(ENC_PREFIX);
}

/**
 * Hashes a user password with per-user random 16-byte salt using Node's built-in scrypt.
 */
export function hashPassword(password: string): string {
  if (!password || password.length < 6) {
    throw new Error("Password must be at least 6 characters long.");
  }
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${SCRYPT_PREFIX}${salt}:${derived}`;
}

/**
 * Constant-time password verification against a stored scrypt:v1 hash.
 */
export function verifyPassword(password: string, storedHash: string | null | undefined): boolean {
  if (!password || !storedHash || !storedHash.startsWith(SCRYPT_PREFIX)) {
    return false;
  }
  const parts = storedHash.slice(SCRYPT_PREFIX.length).split(":");
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(expectedHex, "hex");
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

/**
 * Lightweight Cookie header parser (zero external dependencies).
 */
export function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader || typeof cookieHeader !== "string") return result;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      result[key] = rawVal;
    }
  }
  return result;
}

/**
 * Builds an HttpOnly SameSite=Lax Set-Cookie header value for session tokens.
 */
export function buildSessionCookie(token: string, maxAgeSec: number = 86400): string {
  const isProd = process.env.NODE_ENV === "production";
  const secureFlag = isProd ? "; Secure" : "";
  return `valkyrie_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secureFlag}`;
}

export function buildClearSessionCookie(): string {
  const isProd = process.env.NODE_ENV === "production";
  const secureFlag = isProd ? "; Secure" : "";
  return `valkyrie_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag}`;
}
