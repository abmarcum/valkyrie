import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { verifyPassword } from "@/lib/crypto";
import {
  buildSessionCookie,
  ensureBootstrapData,
  isQuickLoginEnabled,
  signSessionToken,
  type SessionUser,
  type UserRole,
} from "@/lib/auth";

const loginSchema = z.object({
  mode: z.enum(["password", "quick"]).default("password"),
  email: z.string().trim().min(1).max(160),
  password: z.string().optional(),
});

export async function POST(request: Request) {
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
      if (!password || !user || !user.passwordHash || !verifyPassword(password, user.passwordHash)) {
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
