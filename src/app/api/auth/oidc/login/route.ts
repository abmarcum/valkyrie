import crypto from "crypto";
import { NextResponse } from "next/server";
import { isOidcConfigured } from "@/lib/auth";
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

/**
 * Initiates Enterprise OIDC SSO (Okta, Microsoft Entra ID, Google Workspace) with PKCE & CSRF state cookie.
 */
export async function GET(request: Request) {
  const limited = await enforceRateLimit(request, "oidc-login", 20, 60);
  if (limited) return limited;

  if (!isOidcConfigured()) {
    return NextResponse.json(
      { error: "Enterprise OIDC SSO is not configured on this deployment." },
      { status: 503 }
    );
  }

  const issuer = process.env.OIDC_ISSUER_URL!.replace(/\/+$/, "");
  if (!isSafeOidcEndpoint(issuer)) {
    return NextResponse.json({ error: "OIDC_ISSUER_URL must use HTTPS." }, { status: 500 });
  }

  const clientId = process.env.OIDC_CLIENT_ID!;
  const origin = new URL(request.url).origin;
  const redirectUri = `${origin}/api/auth/oidc/callback`;

  try {
    const discoveryRes = await fetch(`${issuer}/.well-known/openid-configuration`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!discoveryRes.ok) {
      return NextResponse.json({ error: "Failed to fetch OIDC discovery document." }, { status: 502 });
    }
    const discovery = (await discoveryRes.json()) as { authorization_endpoint?: string };
    if (!isSafeOidcEndpoint(discovery.authorization_endpoint)) {
      return NextResponse.json({ error: "Invalid OIDC authorization endpoint." }, { status: 502 });
    }

    const state = crypto.randomBytes(24).toString("hex");
    const codeVerifier = crypto.randomBytes(32).toString("base64url");
    const codeChallenge = crypto.createHash("sha256").update(codeVerifier).digest("base64url");

    const authUrl = new URL(discovery.authorization_endpoint);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("client_id", clientId);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("scope", "openid email profile");
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("code_challenge", codeChallenge);
    authUrl.searchParams.set("code_challenge_method", "S256");

    const isProd = process.env.NODE_ENV === "production";
    const secure = isProd ? "; Secure" : "";
    const response = NextResponse.redirect(authUrl.toString());
    response.headers.append(
      "Set-Cookie",
      `valkyrie_oidc_state=${encodeURIComponent(JSON.stringify({ state, codeVerifier }))}; Path=/api/auth/oidc; HttpOnly; SameSite=Lax; Max-Age=600${secure}`
    );
    return response;
  } catch (err) {
    console.error("[OIDC Login] Error:", err);
    return NextResponse.json({ error: "OIDC initialization failed." }, { status: 502 });
  }
}
