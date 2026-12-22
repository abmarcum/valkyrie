import crypto from "crypto";

const ENC_PREFIX = "enc:v1:";
const SCRYPT_PREFIX = "scrypt:v1:";
const KEY_SALT = "valkyrie-vault-aes256gcm-v2";

// Precomputed valid scrypt hash used to equalize login timing when a user does not exist
export const DUMMY_PASSWORD_HASH =
  "scrypt:v1:00000000000000000000000000000000:" + "0".repeat(128);

// Cache derived 32-byte AES keys by SHA-256 fingerprint of seed so scryptSync doesn't stall the event loop
const derivedKeyCache = new Map<string, Buffer>();
const MAX_CACHED_KEYS = 8;

function resolveVaultMaterial(secretSeed?: string): string {
  const material =
    secretSeed ||
    process.env.VALKYRIE_ENCRYPTION_KEY ||
    process.env.JWT_SECRET ||
    "";

  if (!material) {
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        "CRITICAL SECURITY ERROR: VALKYRIE_ENCRYPTION_KEY (or JWT_SECRET) must be configured in production."
      );
    }
    return "valkyrie_dev_vault_key_change_in_production";
  }
  return material;
}

function deriveVaultKey(secretSeed?: string): Buffer {
  const material = resolveVaultMaterial(secretSeed);
  const fingerprint = crypto.createHash("sha256").update(material).digest("hex");
  const cached = derivedKeyCache.get(fingerprint);
  if (cached) return cached;

  const derived = crypto.scryptSync(material, KEY_SALT, 32);
  if (derivedKeyCache.size >= MAX_CACHED_KEYS) {
    const oldest = derivedKeyCache.keys().next().value;
    if (oldest) derivedKeyCache.delete(oldest);
  }
  derivedKeyCache.set(fingerprint, derived);
  return derived;
}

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

export function maskApiKey(key: string): string {
  if (!key) return "";
  if (key.length <= 8) return "********";
  return `${key.slice(0, 4)}...${key.slice(-4)}`;
}

export function isMaskedApiKey(value: string, existing: string): boolean {
  if (!value || !existing) return false;
  return value === maskApiKey(existing);
}

export function hashPassword(password: string): string {
  if (!password || password.length < 8) {
    throw new Error("Password must be at least 8 characters long.");
  }
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${SCRYPT_PREFIX}${salt}:${derived}`;
}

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

export function safeCompareSecret(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const hashA = crypto.createHash("sha256").update(provided).digest();
  const hashB = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}
