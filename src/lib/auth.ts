import crypto from "crypto";
import jwt from "jsonwebtoken";
import { NextResponse } from "next/server";
import { prisma } from "./db";
import { hashPassword } from "./crypto";
import { verifySameOrigin } from "./rate-limit";

export type UserRole = "admin" | "developer" | "user" | "viewer";

export interface SessionUser {
  id: string;
  email: string;
  username: string;
  name: string;
  role: UserRole;
  tenantId: string;
}

export const SESSION_COOKIE_NAME = "valkyrie_session";
export const VALID_ROLES = new Set<UserRole>(["admin", "developer", "user", "viewer"]);

function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET?.trim();
  if (!secret) {
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        "CRITICAL SECURITY ERROR: JWT_SECRET environment variable must be set in production."
      );
    }
    return "valkyrie_dev_jwt_secret_change_in_production";
  }
  return secret;
}

export function signSessionToken(user: SessionUser, expiresIn: string = "24h"): string {
  return jwt.sign(
    {
      id: user.id,
      email: user.email,
      username: user.username,
      name: user.name,
      role: user.role,
      tenantId: user.tenantId,
    },
    getJwtSecret(),
    { algorithm: "HS256", expiresIn: expiresIn as jwt.SignOptions["expiresIn"] }
  );
}

export function verifySessionToken(token: string): SessionUser | null {
  if (!token) return null;
  try {
    const decoded = jwt.verify(token, getJwtSecret(), {
      algorithms: ["HS256"],
    }) as Record<string, unknown>;
    if (typeof decoded.id !== "string" || typeof decoded.role !== "string") {
      return null;
    }
    return {
      id: decoded.id,
      email: String(decoded.email || `${decoded.username || decoded.id}@valkyrie.app`),
      username: String(decoded.username || decoded.id),
      name: String(decoded.name || decoded.username || "User"),
      role: (VALID_ROLES.has(decoded.role as UserRole) ? decoded.role : "developer") as UserRole,
      tenantId: String(decoded.tenantId || "acme-corp"),
    };
  } catch {
    return null;
  }
}

export function parseCookieHeader(cookieHeader: string | null | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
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

export function buildSessionCookie(token: string, maxAgeSec: number = 86400): string {
  const isProd = process.env.NODE_ENV === "production";
  const secureFlag = isProd ? "; Secure" : "";
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secureFlag}`;
}

export function buildClearSessionCookie(): string {
  const isProd = process.env.NODE_ENV === "production";
  const secureFlag = isProd ? "; Secure" : "";
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag}`;
}

export function getSessionFromRequest(request: Request): SessionUser | null {
  const authHeader = request.headers.get("authorization");
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    const session = verifySessionToken(token);
    if (session) return session;
  }
  const cookies = parseCookieHeader(request.headers.get("cookie"));
  if (cookies[SESSION_COOKIE_NAME]) {
    return verifySessionToken(cookies[SESSION_COOKIE_NAME]);
  }
  return null;
}

export function requireAuth(
  request: Request,
  allowedRoles?: UserRole[]
): { user: SessionUser } | { errorResponse: NextResponse } {
  const csrfError = verifySameOrigin(request);
  if (csrfError) {
    return { errorResponse: csrfError };
  }

  const user = getSessionFromRequest(request);
  if (!user) {
    return {
      errorResponse: NextResponse.json(
        { error: "Unauthorized: Missing or invalid session." },
        { status: 401 }
      ),
    };
  }
  if (allowedRoles && !allowedRoles.includes(user.role)) {
    return {
      errorResponse: NextResponse.json(
        { error: `Forbidden: Role '${user.role}' does not have permission for this action.` },
        { status: 403 }
      ),
    };
  }
  return { user };
}

/**
 * Quick login defaults to FALSE in production (must explicitly set ENABLE_QUICK_LOGIN=true),
 * and defaults to TRUE in local development for zero-friction onboarding.
 */
export function isOidcConfigured(): boolean {
  return Boolean(
    process.env.OIDC_ISSUER_URL &&
      process.env.OIDC_CLIENT_ID &&
      process.env.OIDC_CLIENT_SECRET
  );
}

export function hashApiToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

/**
 * Resolves either a JWT session (Bearer / HttpOnly cookie) OR a revocable DB API token (`vk_live_...`).
 */
export async function requireAuthOrApiToken(
  request: Request,
  allowedRoles?: UserRole[]
): Promise<{ user: SessionUser } | { errorResponse: NextResponse }> {
  const authHeader = request.headers.get("authorization");
  if (authHeader && authHeader.startsWith("Bearer vk_live_")) {
    const rawToken = authHeader.slice(7).trim();
    const tokenHash = hashApiToken(rawToken);
    const record = await prisma.apiToken.findUnique({
      where: { tokenHash },
      include: { user: true },
    });
    if (
      !record ||
      record.revokedAt ||
      (record.expiresAt && record.expiresAt.getTime() <= Date.now())
    ) {
      return {
        errorResponse: NextResponse.json({ error: "Unauthorized: Invalid or revoked API token." }, { status: 401 }),
      };
    }
    void prisma.apiToken
      .update({ where: { id: record.id }, data: { lastUsedAt: new Date() } })
      .catch(() => {});

    const sessionUser: SessionUser = {
      id: record.user.id,
      email: record.user.email,
      username: record.user.email.split("@")[0],
      name: record.user.name || record.user.email.split("@")[0],
      role: (VALID_ROLES.has(record.user.role as UserRole) ? record.user.role : "developer") as UserRole,
      tenantId: record.user.tenantId,
    };
    if (allowedRoles && !allowedRoles.includes(sessionUser.role)) {
      return {
        errorResponse: NextResponse.json(
          { error: `Forbidden: Role '${sessionUser.role}' does not have permission for this action.` },
          { status: 403 }
        ),
      };
    }
    return { user: sessionUser };
  }

  return requireAuth(request, allowedRoles);
}

export function isQuickLoginEnabled(): boolean {
  const explicit = process.env.ENABLE_QUICK_LOGIN?.trim().toLowerCase();
  if (explicit === "true" || explicit === "1") return true;
  if (explicit === "false" || explicit === "0") return false;
  return process.env.NODE_ENV !== "production";
}

let bootstrapPromise: Promise<void> | null = null;

/**
 * Idempotently seeds default tenant, system settings row, and bootstrap admin account.
 * In production, ADMIN_PASSWORD must be configured to seed the initial admin password.
 */
export async function ensureBootstrapData(): Promise<void> {
  if (!bootstrapPromise) {
    bootstrapPromise = (async () => {
      await prisma.tenant.upsert({
        where: { id: "acme-corp" },
        update: {},
        create: {
          id: "acme-corp",
          name: "Acme Corporation",
          monthlyBudgetUsd: 250,
        },
      });

      await prisma.systemSetting.upsert({
        where: { id: "global" },
        update: {},
        create: {
          id: "global",
          selectedProvider: process.env.ANTHROPIC_API_KEY
            ? "anthropic"
            : process.env.GEMINI_API_KEY
              ? "google"
              : process.env.OPENAI_API_KEY
                ? "openai"
                : "anthropic",
          selectedModel: process.env.ANTHROPIC_API_KEY
            ? "claude-sonnet-4-5-20250929"
            : process.env.GEMINI_API_KEY
              ? "gemini-2.5-pro"
              : process.env.OPENAI_API_KEY
                ? "gpt-4o"
                : "claude-sonnet-4-5-20250929",
          defaultRunBudgetUsd: 5.0,
          sandboxEnabled: process.env.VERCEL_SANDBOX_ENABLED === "true",
          sandboxImage: process.env.VERCEL_SANDBOX_IMAGE || "",
        },
      });

      const adminEmail = (process.env.ADMIN_EMAIL || "admin@valkyrie.app").trim().toLowerCase();
      const existingAdmin = await prisma.user.findUnique({ where: { email: adminEmail } });
      if (!existingAdmin) {
        const configuredPass = process.env.ADMIN_PASSWORD?.trim();
        const passwordHash = configuredPass
          ? hashPassword(configuredPass)
          : process.env.NODE_ENV !== "production"
            ? hashPassword("valkyrie-admin-dev")
            : null;
        await prisma.user.create({
          data: {
            id: "admin",
            email: adminEmail,
            name: "Valkyrie Admin",
            passwordHash,
            role: "admin",
            tenantId: "acme-corp",
          },
        });
      }
    })().catch((err) => {
      bootstrapPromise = null;
      throw err;
    });
  }
  await bootstrapPromise;
}
