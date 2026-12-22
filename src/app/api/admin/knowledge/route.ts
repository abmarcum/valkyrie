import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { ensureBootstrapData, requireAuth } from "@/lib/auth";
import { recordAuditLog } from "@/lib/audit";

const createSchema = z.object({
  title: z.string().trim().min(2).max(160),
  category: z.enum(["template", "sdk", "rfc", "compliance", "terraform"]).default("template"),
  tags: z.string().trim().max(300).default(""),
  content: z.string().trim().min(10).max(100_000),
  tenantId: z.string().optional(),
});

export async function GET(request: Request) {
  const auth = requireAuth(request, ["admin", "developer"]);
  if ("errorResponse" in auth) return auth.errorResponse;

  await ensureBootstrapData();
  const where = auth.user.role === "admin" ? {} : { tenantId: auth.user.tenantId };
  const docs = await prisma.knowledgeDoc.findMany({
    where,
    orderBy: { updatedAt: "desc" },
    take: 100,
    select: {
      id: true,
      tenantId: true,
      title: true,
      category: true,
      tags: true,
      content: true,
      updatedAt: true,
    },
  });
  return NextResponse.json(docs);
}

export async function POST(request: Request) {
  const auth = requireAuth(request, ["admin"]);
  if ("errorResponse" in auth) return auth.errorResponse;

  await ensureBootstrapData();
  const raw = await request.json().catch(() => null);
  const parsed = createSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message || "Invalid knowledge doc." }, { status: 400 });
  }

  const doc = await prisma.knowledgeDoc.create({
    data: {
      tenantId: parsed.data.tenantId || auth.user.tenantId || "acme-corp",
      title: parsed.data.title,
      category: parsed.data.category,
      tags: parsed.data.tags,
      content: parsed.data.content,
    },
  });

  await recordAuditLog({
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: "ADD_KNOWLEDGE_DOC",
    resourceType: "knowledge_doc",
    resourceId: doc.id,
    metadata: { title: doc.title, category: doc.category },
    request,
  });

  return NextResponse.json(doc, { status: 201 });
}

export async function DELETE(request: Request) {
  const auth = requireAuth(request, ["admin"]);
  if ("errorResponse" in auth) return auth.errorResponse;

  const id = new URL(request.url).searchParams.get("id");
  if (!id) return NextResponse.json({ error: "Missing id." }, { status: 400 });

  try {
    await prisma.knowledgeDoc.delete({ where: { id } });
    await recordAuditLog({
      actorId: auth.user.id,
      actorEmail: auth.user.email,
      action: "DELETE_KNOWLEDGE_DOC",
      resourceType: "knowledge_doc",
      resourceId: id,
      request,
    });
    return NextResponse.json({ success: true });
  } catch {
    return NextResponse.json({ error: "Document not found." }, { status: 404 });
  }
}
