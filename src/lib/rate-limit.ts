import { NextResponse } from "next/server";

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSec: number;
}

const MAX_LOCAL_KEYS = 5000;
const localWindows = new Map<string, number[]>();

/**
 * Sliding-window rate limiter.
 * Uses Upstash Redis REST API automatically when UPSTASH_REDIS_REST_URL & UPSTASH_REDIS_REST_TOKEN
 * are set (distributed across all Vercel instances), falling back to a bounded per-instance Map.
 */
export async function checkRateLimit(params: {
  key: string;
  limit: number;
  windowSec: number;
}): Promise<RateLimitResult> {
  if (process.env.NODE_ENV === "test") {
    return { allowed: true, retryAfterSec: 0 };
  }

  const redisUrl = process.env.UPSTASH_REDIS_REST_URL;
  const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (redisUrl && redisToken) {
    try {
      const bucket = Math.floor(Date.now() / (params.windowSec * 1000));
      const redisKey = `valkyrie:rl:${params.key}:${bucket}`;
      const res = await fetch(`${redisUrl.replace(/\/+$/, "")}/pipeline`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${redisToken}`,
          "Content-Type": "application/json",
        },
        signal: AbortSignal.timeout(2500),
        body: JSON.stringify([
          ["INCR", redisKey],
          ["EXPIRE", redisKey, String(params.windowSec)],
        ]),
      });
      if (res.ok) {
        const data = (await res.json()) as Array<{ result?: number }>;
        const count = Number(data?.[0]?.result) || 0;
        if (count > params.limit) {
          return { allowed: false, retryAfterSec: params.windowSec };
        }
        return { allowed: true, retryAfterSec: 0 };
      }
    } catch {
      // Fall through to local limiter if Redis is transiently unreachable
    }
  }

  const now = Date.now();
  const windowMs = params.windowSec * 1000;
  const cutoff = now - windowMs;
  const hits = (localWindows.get(params.key) || []).filter((ts) => ts > cutoff);

  if (hits.length >= params.limit) {
    localWindows.set(params.key, hits);
    const retryAfterMs = Math.max(1000, hits[0] + windowMs - now);
    return { allowed: false, retryAfterSec: Math.ceil(retryAfterMs / 1000) };
  }

  hits.push(now);
  if (!localWindows.has(params.key) && localWindows.size >= MAX_LOCAL_KEYS) {
    const oldestKey = localWindows.keys().next().value;
    if (oldestKey !== undefined) localWindows.delete(oldestKey);
  }
  localWindows.set(params.key, hits);
  return { allowed: true, retryAfterSec: 0 };
}

export function getClientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  return request.headers.get("x-real-ip")?.trim() || "unknown";
}

export async function enforceRateLimit(
  request: Request,
  bucket: string,
  limit: number,
  windowSec: number,
  userId?: string
): Promise<NextResponse | null> {
  const identity = userId ? `u:${userId}` : `ip:${getClientIp(request)}`;
  const res = await checkRateLimit({ key: `${bucket}:${identity}`, limit, windowSec });
  if (!res.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Please slow down and try again shortly." },
      {
        status: 429,
        headers: { "Retry-After": String(res.retryAfterSec) },
      }
    );
  }
  return null;
}

/**
 * Defense-in-depth CSRF check for cookie-authenticated mutating requests.
 * If an Origin header is sent by a browser, verify its host matches the request Host header.
 */
export function verifySameOrigin(request: Request): NextResponse | null {
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return null;
  }
  // Bearer-authenticated API callers are not vulnerable to cookie CSRF
  if (request.headers.get("authorization")?.startsWith("Bearer ")) {
    return null;
  }

  const origin = request.headers.get("origin");
  if (!origin) return null;

  const host = request.headers.get("x-forwarded-host") || request.headers.get("host");
  if (!host) return null;

  try {
    const parsedOrigin = new URL(origin);
    if (parsedOrigin.host.toLowerCase() !== host.toLowerCase()) {
      return NextResponse.json(
        { error: "Forbidden: Cross-origin state-changing request rejected." },
        { status: 403 }
      );
    }
  } catch {
    return NextResponse.json({ error: "Forbidden: Malformed Origin header." }, { status: 403 });
  }
  return null;
}
