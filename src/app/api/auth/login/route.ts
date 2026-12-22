import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { DUMMY_PASSWORD_HASH, verifyPassword } from "@/lib/crypto";
import {
  buildSessionCookie,
  ensureBootstrapData,
  isQuickLoginEnabled,
  signSessionToken,
  type SessionUser,
  type UserRole,
} from "@/lib/auth";
import { enforceRateLimit, verifySameOrigin } from "@/lib/rate-limit";

const loginSchema = z.object({
  mode: z.enum(["password", "quick"]).default("password"),
  email: z.string().trim().min(1).max(160),
  password: z.string().max(128).optional(),
});

export async function POST(request: Request) {
  const csrfError = verifySameOrigin(request);
  if (csrfError) return csrfError;

  const limited = await enforceRateLimit(request, "auth-login", 20, 60);
  if (limited) return limited;

  try {
    await ensureBootstrapData();
    const raw = await request.json().catch(() => null);
    const parsed = loginSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json({ error: "Please provide valid login credentials." }, { status: 400 });
    }

    const { mode, email, password } = parsed.data;
    const normalized = email.toLowerCase();
    const lookupEmail = normalized.includes("@") ? normalized : `${normalized}@valkyrie.app`;
    const username = lookupEmail.split("@")[0];

    let user = await prisma.user.findUnique({ where: { email: lookupEmail } });

    if (mode === "quick") {
      if (!isQuickLoginEnabled()) {
        return NextResponse.json(
          { error: "Quick login is disabled on this deployment. Sign in with email and password." },
          { status: 403 }
        );
      }
      if (!/^[a-zA-Z0-9_.-]{1,64}$/.test(username)) {
        return NextResponse.json(
          { error: "Username must be 1-64 alphanumeric, '.', '_', or '-' characters." },
          { status: 400 }
        );
      }
      // Security: Never allow quick login to bypass password auth on password-protected or admin accounts in production
      if (user && (user.role === "admin" || user.passwordHash) && process.env.NODE_ENV === "production") {
        return NextResponse.json(
          { error: "This account requires password authentication." },
          { status: 403 }
        );
      }
      if (!user) {
        user = await prisma.user.create({
          data: {
            email: lookupEmail,
            name: username.charAt(0).toUpperCase() + username.slice(1),
            role: "developer",
            tenantId: "acme-corp",
          },
        });
      }
    } else {
      // Constant-time equalization: always run scrypt even if user does not exist
      const storedHash = user?.passwordHash || DUMMY_PASSWORD_HASH;
      const passwordValid = Boolean(password) && verifyPassword(password || "", storedHash);
      if (!user || !user.passwordHash || !passwordValid) {
        return NextResponse.json({ error: "Invalid email or password." }, { status: 401 });
      }
    }

    const sessionUser: SessionUser = {
      id: user.id,
      email: user.email,
      username,
      name: user.name || username,
      role: user.role as UserRole,
      tenantId: user.tenantId,
    };

    const token = signSessionToken(sessionUser, "24h");
    const response = NextResponse.json({
      user: sessionUser,
      access_token: token,
      token_type: "Bearer",
      expires_in: 86400,
    });
    response.headers.set("Set-Cookie", buildSessionCookie(token, 86400));
    return response;
  } catch (err) {
    console.error("[AuthLogin] Error:", err);
    return NextResponse.json({ error: "Authentication service error." }, { status: 500 });
  }
}
