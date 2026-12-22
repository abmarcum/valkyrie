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
import { safeCompareSecret } from "@/lib/crypto";
import { recordAuditLog } from "@/lib/audit";
import { enforceRateLimit } from "@/lib/rate-limit";

function isSafeOidcEndpoint(rawUrl: string | undefined): rawUrl is string {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "https:") return true;
    return process.env.NODE_ENV !== "production" && parsed.hostname === "localhost";
  } catch {
    return false;
  }
}

export async function GET(request: Request) {
  const limited = await enforceRateLimit(request, "oidc-callback", 20, 60);
  if (limited) return limited;

  const url = new URL(request.url);
  const origin = url.origin;
  const isProd = process.env.NODE_ENV === "production";
  const secure = isProd ? "; Secure" : "";
  const clearStateCookie = `valkyrie_oidc_state=; Path=/api/auth/oidc; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;

  const failRedirect = (reason: string) => {
    const res = NextResponse.redirect(`${origin}/login?error=${encodeURIComponent(reason)}`);
    res.headers.append("Set-Cookie", clearStateCookie);
    return res;
  };

  if (!isOidcConfigured()) {
    return failRedirect("oidc_not_configured");
  }

  const code = url.searchParams.get("code");
  const returnedState = url.searchParams.get("state");
  const cookies = parseCookieHeader(request.headers.get("cookie"));
  const rawStateCookie = cookies.valkyrie_oidc_state;

  if (!code || !returnedState || !rawStateCookie) {
    return failRedirect("invalid_oidc_state");
  }

  let savedState: string;
  let codeVerifier: string;
  try {
    const parsed = JSON.parse(rawStateCookie) as { state?: string; codeVerifier?: string };
    savedState = parsed.state || "";
    codeVerifier = parsed.codeVerifier || "";
  } catch {
    return failRedirect("invalid_oidc_state");
  }

  if (!savedState || !safeCompareSecret(savedState, returnedState)) {
    return failRedirect("csrf_state_mismatch");
  }

  const issuer = process.env.OIDC_ISSUER_URL!.replace(/\/+$/, "");
  if (!isSafeOidcEndpoint(issuer)) {
    return failRedirect("invalid_oidc_issuer");
  }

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
    if (!isSafeOidcEndpoint(discovery.token_endpoint) || !isSafeOidcEndpoint(discovery.userinfo_endpoint)) {
      return failRedirect("oidc_discovery_error");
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
      return failRedirect("oidc_token_exchange_failed");
    }
    const tokenData = (await tokenRes.json()) as { access_token?: string };
    if (!tokenData.access_token) {
      return failRedirect("oidc_missing_access_token");
    }

    const userInfoRes = await fetch(discovery.userinfo_endpoint, {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!userInfoRes.ok) {
      return failRedirect("oidc_userinfo_failed");
    }
    const profile = (await userInfoRes.json()) as {
      email?: string;
      email_verified?: boolean;
      name?: string;
    };

    // Security: Reject unverified emails to prevent OIDC account takeover
    if (profile.email_verified === false) {
      return failRedirect("oidc_email_not_verified");
    }

    const email = profile.email?.trim().toLowerCase();
    if (!email || !email.includes("@")) {
      return failRedirect("oidc_no_email");
    }

    // Optional allowed domain restriction (OIDC_ALLOWED_DOMAINS="acme.com,corp.acme.com")
    const allowedDomainsRaw = process.env.OIDC_ALLOWED_DOMAINS?.trim();
    if (allowedDomainsRaw) {
      const allowedDomains = new Set(
        allowedDomainsRaw
          .split(",")
          .map((d) => d.trim().toLowerCase())
          .filter(Boolean)
      );
      const emailDomain = email.split("@")[1] || "";
      if (!allowedDomains.has(emailDomain)) {
        return failRedirect("oidc_domain_not_allowed");
      }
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
    response.headers.append("Set-Cookie", clearStateCookie);
    return response;
  } catch (err) {
    console.error("[OIDC Callback] Error:", err);
    return failRedirect("oidc_callback_error");
  }
}
