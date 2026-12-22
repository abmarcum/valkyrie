import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { ensureBootstrapData, requireAuth } from "@/lib/auth";

const createTenantSchema = z.object({
  name: z.string().trim().min(2).max(120),
  monthlyBudgetUsd: z.number().min(0).max(1_000_000).nullable().optional(),
});

const patchTenantSchema = z.object({
  id: z.string().min(1),
  monthlyBudgetUsd: z.number().min(0).max(1_000_000).nullable(),
});

export async function GET(request: Request) {
  const auth = requireAuth(request, ["admin"]);
  if ("errorResponse" in auth) return auth.errorResponse;

  await ensureBootstrapData();
  const tenants = await prisma.tenant.findMany({
    orderBy: { createdAt: "asc" },
    include: {
      _count: { select: { users: true, projects: true } },
    },
  });
  return NextResponse.json(tenants);
}

export async function POST(request: Request) {
  const auth = requireAuth(request, ["admin"]);
  if ("errorResponse" in auth) return auth.errorResponse;

  const raw = await request.json().catch(() => null);
  const parsed = createTenantSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid tenant details." }, { status: 400 });
  }

  const slug =
    parsed.data.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 48) || `tenant-${Date.now()}`;

  const tenant = await prisma.tenant.create({
    data: {
      id: `${slug}-${Math.random().toString(36).slice(2, 6)}`,
      name: parsed.data.name,
      monthlyBudgetUsd: parsed.data.monthlyBudgetUsd ?? null,
    },
  });

  return NextResponse.json(tenant, { status: 201 });
}

export async function PATCH(request: Request) {
  const auth = requireAuth(request, ["admin"]);
  if ("errorResponse" in auth) return auth.errorResponse;

  const raw = await request.json().catch(() => null);
  const parsed = patchTenantSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid budget update payload." }, { status: 400 });
  }

  const updated = await prisma.tenant.update({
    where: { id: parsed.data.id },
    data: { monthlyBudgetUsd: parsed.data.monthlyBudgetUsd },
  });
  return NextResponse.json(updated);
}
