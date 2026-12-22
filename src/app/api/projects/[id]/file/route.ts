import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requireAuthOrApiToken } from "@/lib/auth";
import { isValidFilePath, isValidProjectId } from "@/lib/codegen/path-safety";
import {
  getProjectFile,
  loadAllProjectFiles,
  upsertProjectFile,
} from "@/lib/codegen/workspace-store";
import { buildVerificationScorecard } from "@/lib/codegen/security-scan";

const putFileSchema = z.object({
  path: z.string().min(1).max(300),
  content: z.string().max(512 * 1024),
  reason: z.string().max(200).optional(),
});

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuthOrApiToken(request);
  if ("errorResponse" in auth) return auth.errorResponse;

  const { id } = await context.params;
  const filePath = new URL(request.url).searchParams.get("path") || "";
  if (!isValidProjectId(id) || !isValidFilePath(filePath)) {
    return NextResponse.json({ error: "Invalid project ID or file path." }, { status: 400 });
  }

  const project = await prisma.project.findUnique({
    where: { id },
    select: { tenantId: true, programmingLanguage: true },
  });
  if (!project || (auth.user.role !== "admin" && project.tenantId !== auth.user.tenantId)) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  const file = await getProjectFile(id, filePath);
  if (!file) {
    return NextResponse.json({ error: "File not found." }, { status: 404 });
  }

  return NextResponse.json({
    path: file.path,
    content: file.content,
    role: file.role,
    sizeBytes: file.sizeBytes,
    updatedBy: file.updatedBy,
    updatedAt: file.updatedAt,
  });
}

export async function PUT(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuthOrApiToken(request, ["admin", "developer", "user"]);
  if ("errorResponse" in auth) return auth.errorResponse;

  const { id } = await context.params;
  if (!isValidProjectId(id)) {
    return NextResponse.json({ error: "Invalid project ID." }, { status: 400 });
  }

  const project = await prisma.project.findUnique({
    where: { id },
    select: { tenantId: true, programmingLanguage: true },
  });
  if (!project || (auth.user.role !== "admin" && project.tenantId !== auth.user.tenantId)) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  const raw = await request.json().catch(() => null);
  const parsed = putFileSchema.safeParse(raw);
  if (!parsed.success || !isValidFilePath(parsed.data.path)) {
    return NextResponse.json({ error: "Invalid file path or content payload." }, { status: 400 });
  }

  const saved = await upsertProjectFile({
    projectId: id,
    filePath: parsed.data.path,
    content: parsed.data.content,
    agent: `User (${auth.user.username})`,
    reason: parsed.data.reason || "Inline manual edit",
  });

  // Refresh OWASP + Quality scorecard after manual edit
  const allFiles = await loadAllProjectFiles(id);
  const scorecard = buildVerificationScorecard(allFiles, {
    language: project.programmingLanguage,
  });
  await prisma.agentRun
    .update({
      where: { projectId: id },
      data: { verificationJson: JSON.stringify(scorecard) },
    })
    .catch(() => {});

  return NextResponse.json({ success: true, ...saved, verificationReport: scorecard });
}
