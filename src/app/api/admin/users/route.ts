import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { ensureBootstrapData, requireAuth } from "@/lib/auth";
import { hashPassword } from "@/lib/crypto";

const createUserSchema = z.object({
  email: z.string().trim().email(),
  name: z.string().trim().min(1).max(120).optional(),
  password: z.string().min(8).max(128).optional(),
  role: z.enum(["admin", "developer", "user", "viewer"]).default("developer"),
  tenantId: z.string().min(1).default("acme-corp"),
});

const patchUserSchema = z.object({
  id: z.string().min(1),
  role: z.enum(["admin", "developer", "user", "viewer"]).optional(),
  tenantId: z.string().min(1).optional(),
  password: z.string().min(8).max(128).optional(),
});

export async function GET(request: Request) {
  const auth = requireAuth(request, ["admin"]);
  if ("errorResponse" in auth) return auth.errorResponse;

  await ensureBootstrapData();
  const users = await prisma.user.findMany({
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      tenantId: true,
      createdAt: true,
      tenant: { select: { name: true } },
    },
  });
  return NextResponse.json(users);
}

export async function POST(request: Request) {
  const auth = requireAuth(request, ["admin"]);
  if ("errorResponse" in auth) return auth.errorResponse;

  const raw = await request.json().catch(() => null);
  const parsed = createUserSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message || "Invalid user payload." }, { status: 400 });
  }

  const tenant = await prisma.tenant.findUnique({ where: { id: parsed.data.tenantId }, select: { id: true } });
  if (!tenant) {
    return NextResponse.json({ error: "Target tenant does not exist." }, { status: 400 });
  }

  try {
    const user = await prisma.user.create({
      data: {
        email: parsed.data.email.toLowerCase(),
        name: parsed.data.name || parsed.data.email.split("@")[0],
        passwordHash: parsed.data.password ? hashPassword(parsed.data.password) : null,
        role: parsed.data.role,
        tenantId: parsed.data.tenantId,
      },
      select: { id: true, email: true, name: true, role: true, tenantId: true, createdAt: true },
    });
    return NextResponse.json(user, { status: 201 });
  } catch {
    return NextResponse.json({ error: "A user with that email already exists." }, { status: 409 });
  }
}

export async function PATCH(request: Request) {
  const auth = requireAuth(request, ["admin"]);
  if ("errorResponse" in auth) return auth.errorResponse;

  const raw = await request.json().catch(() => null);
  const parsed = patchUserSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid user update payload." }, { status: 400 });
  }

  try {
    if (parsed.data.tenantId) {
      const tenant = await prisma.tenant.findUnique({ where: { id: parsed.data.tenantId }, select: { id: true } });
      if (!tenant) {
        return NextResponse.json({ error: "Target tenant does not exist." }, { status: 400 });
      }
    }
    const updated = await prisma.user.update({
      where: { id: parsed.data.id },
      data: {
        ...(parsed.data.role ? { role: parsed.data.role } : {}),
        ...(parsed.data.tenantId ? { tenantId: parsed.data.tenantId } : {}),
        ...(parsed.data.password ? { passwordHash: hashPassword(parsed.data.password) } : {}),
      },
      select: { id: true, email: true, name: true, role: true, tenantId: true },
    });
    return NextResponse.json(updated);
  } catch {
    return NextResponse.json({ error: "User not found." }, { status: 404 });
  }
}

export async function DELETE(request: Request) {
  const auth = requireAuth(request, ["admin"]);
  if ("errorResponse" in auth) return auth.errorResponse;

  const { searchParams } = new URL(request.url);
  const id = searchParams.get("id");
  if (!id) return NextResponse.json({ error: "Missing user id." }, { status: 400 });
  if (id === auth.user.id) {
    return NextResponse.json({ error: "Cannot delete your own active admin account." }, { status: 400 });
  }

  try {
    await prisma.user.delete({ where: { id } });
    return NextResponse.json({ success: true });
  } catch {
    return NextResponse.json({ error: "User not found." }, { status: 404 });
  }
}
