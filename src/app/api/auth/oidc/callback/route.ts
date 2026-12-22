import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import {
  buildSessionCookie,
  ensureBootstrapData,
  isOidcConfigured,
  parseCookieHeader,
  signSessionToken,
  type UserRole,
} from "@/lib/auth";
import { recordAuditLog } from "@/lib/audit";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const origin = url.origin;

  if (!isOidcConfigured()) {
    return NextResponse.redirect(`${origin}/login?error=oidc_not_configured`);
  }

  const code = url.searchParams.get("code");
  const returnedState = url.searchParams.get("state");
  const cookies = parseCookieHeader(request.headers.get("cookie"));
  const rawStateCookie = cookies.valkyrie_oidc_state;

  if (!code || !returnedState || !rawStateCookie) {
    return NextResponse.redirect(`${origin}/login?error=invalid_oidc_state`);
  }

  let savedState = "";
  let codeVerifier = "";
  try {
    const parsed = JSON.parse(rawStateCookie) as { state?: string; codeVerifier?: string };
    savedState = parsed.state || "";
    codeVerifier = parsed.codeVerifier || "";
  } catch {
    return NextResponse.redirect(`${origin}/login?error=invalid_oidc_state`);
  }

  if (!savedState || savedState !== returnedState) {
    return NextResponse.redirect(`${origin}/login?error=csrf_state_mismatch`);
  }

  const issuer = process.env.OIDC_ISSUER_URL!.replace(/\/+$/, "");
  const clientId = process.env.OIDC_CLIENT_ID!;
  const clientSecret = process.env.OIDC_CLIENT_SECRET!;
  const redirectUri = `${origin}/api/auth/oidc/callback`;

  try {
    await ensureBootstrapData();
    const discoveryRes = await fetch(`${issuer}/.well-known/openid-configuration`, {
      signal: AbortSignal.timeout(10_000),
    });
    const discovery = (await discoveryRes.json()) as {
      token_endpoint?: string;
      userinfo_endpoint?: string;
    };
    if (!discovery.token_endpoint || !discovery.userinfo_endpoint) {
      return NextResponse.redirect(`${origin}/login?error=oidc_discovery_error`);
    }

    const tokenRes = await fetch(discovery.token_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      signal: AbortSignal.timeout(15_000),
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        client_id: clientId,
        client_secret: clientSecret,
        code_verifier: codeVerifier,
      }).toString(),
    });

    if (!tokenRes.ok) {
      return NextResponse.redirect(`${origin}/login?error=oidc_token_exchange_failed`);
    }
    const tokenData = (await tokenRes.json()) as { access_token?: string };
    if (!tokenData.access_token) {
      return NextResponse.redirect(`${origin}/login?error=oidc_missing_access_token`);
    }

    const userInfoRes = await fetch(discovery.userinfo_endpoint, {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!userInfoRes.ok) {
      return NextResponse.redirect(`${origin}/login?error=oidc_userinfo_failed`);
    }
    const profile = (await userInfoRes.json()) as { email?: string; name?: string };
    const email = profile.email?.trim().toLowerCase();
    if (!email) {
      return NextResponse.redirect(`${origin}/login?error=oidc_no_email`);
    }

    let user = await prisma.user.findUnique({ where: { email } });
    if (!user) {
      user = await prisma.user.create({
        data: {
          email,
          name: profile.name || email.split("@")[0],
          role: "developer",
          tenantId: "acme-corp",
        },
      });
    }

    const token = signSessionToken(
      {
        id: user.id,
        email: user.email,
        username: user.email.split("@")[0],
        name: user.name || user.email.split("@")[0],
        role: user.role as UserRole,
        tenantId: user.tenantId,
      },
      "24h"
    );

    await recordAuditLog({
      actorId: user.id,
      actorEmail: user.email,
      action: "OIDC_LOGIN",
      resourceType: "user",
      resourceId: user.id,
      request,
    });

    const response = NextResponse.redirect(`${origin}/dashboard`);
    response.headers.append("Set-Cookie", buildSessionCookie(token, 86400));
    response.headers.append(
      "Set-Cookie",
      `valkyrie_oidc_state=; Path=/api/auth/oidc; HttpOnly; SameSite=Lax; Max-Age=0`
    );
    return response;
  } catch (err) {
    console.error("[OIDC Callback] Error:", err);
    return NextResponse.redirect(`${origin}/login?error=oidc_callback_error`);
  }
}
