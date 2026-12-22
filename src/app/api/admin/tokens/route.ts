import crypto from "crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { hashApiToken, requireAuth } from "@/lib/auth";
import { recordAuditLog } from "@/lib/audit";

const createTokenSchema = z.object({
  name: z.string().trim().min(2).max(100),
  expiresInDays: z.number().int().min(1).max(365).default(90),
});

export async function GET(request: Request) {
  const auth = requireAuth(request, ["admin", "developer"]);
  if ("errorResponse" in auth) return auth.errorResponse;

  const where = auth.user.role === "admin" ? {} : { userId: auth.user.id };
  const tokens = await prisma.apiToken.findMany({
    where,
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      name: true,
      prefix: true,
      lastUsedAt: true,
      expiresAt: true,
      revokedAt: true,
      createdAt: true,
      user: { select: { email: true, role: true } },
    },
  });
  return NextResponse.json(tokens);
}

export async function POST(request: Request) {
  const auth = requireAuth(request, ["admin", "developer"]);
  if ("errorResponse" in auth) return auth.errorResponse;

  const raw = await request.json().catch(() => null);
  const parsed = createTokenSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid token request." }, { status: 400 });
  }

  const rawToken = `vk_live_${crypto.randomBytes(24).toString("hex")}`;
  const prefix = rawToken.slice(0, 14);
  const expiresAt = new Date(Date.now() + parsed.data.expiresInDays * 86400 * 1000);

  const created = await prisma.apiToken.create({
    data: {
      name: parsed.data.name,
      prefix,
      tokenHash: hashApiToken(rawToken),
      userId: auth.user.id,
      expiresAt,
    },
    select: { id: true, name: true, prefix: true, expiresAt: true, createdAt: true },
  });

  await recordAuditLog({
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: "CREATE_API_TOKEN",
    resourceType: "api_token",
    resourceId: created.id,
    metadata: { name: created.name, prefix },
    request,
  });

  // Plaintext token is returned ONCE at creation time
  return NextResponse.json({ ...created, token: rawToken }, { status: 201 });
}

export async function DELETE(request: Request) {
  const auth = requireAuth(request, ["admin", "developer"]);
  if ("errorResponse" in auth) return auth.errorResponse;

  const id = new URL(request.url).searchParams.get("id");
  if (!id) return NextResponse.json({ error: "Missing token id." }, { status: 400 });

  const existing = await prisma.apiToken.findUnique({ where: { id } });
  if (!existing || (auth.user.role !== "admin" && existing.userId !== auth.user.id)) {
    return NextResponse.json({ error: "Token not found." }, { status: 404 });
  }

  await prisma.apiToken.update({
    where: { id },
    data: { revokedAt: new Date() },
  });

  await recordAuditLog({
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: "REVOKE_API_TOKEN",
    resourceType: "api_token",
    resourceId: id,
    request,
  });

  return NextResponse.json({ success: true });
}
