import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuthOrApiToken } from "@/lib/auth";
import { isValidProjectId } from "@/lib/codegen/path-safety";
import { recordAuditLog } from "@/lib/audit";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuthOrApiToken(request);
  if ("errorResponse" in auth) return auth.errorResponse;

  const { id } = await context.params;
  if (!isValidProjectId(id)) {
    return NextResponse.json({ error: "Invalid project ID." }, { status: 400 });
  }

  // Fast metadata check first so unchanged 3s polls return 304 without loading large JSON/files
  const meta = await prisma.project.findUnique({
    where: { id },
    select: {
      tenantId: true,
      updatedAt: true,
      prUrl: true,
      previewUrl: true,
      prApprovedBy: true,
      agentRun: { select: { status: true, updatedAt: true } },
      _count: { select: { files: true } },
    },
  });

  if (!meta || (auth.user.role !== "admin" && meta.tenantId !== auth.user.tenantId)) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  const etag = `W/"${meta.agentRun?.status || "PLANNING"}-${meta.agentRun?.updatedAt.getTime() || 0}-${meta.updatedAt.getTime()}-${meta._count.files}-${meta.prUrl ? 1 : 0}-${meta.previewUrl ? 1 : 0}-${meta.prApprovedBy ? 1 : 0}"`;
  if (request.headers.get("if-none-match") === etag) {
    return new NextResponse(null, {
      status: 304,
      headers: { ETag: etag, "Cache-Control": "no-cache" },
    });
  }

  const project = await prisma.project.findUnique({
    where: { id },
    include: {
      agentRun: true,
      files: {
        select: { path: true, role: true, sizeBytes: true, updatedBy: true, updatedAt: true },
        orderBy: { path: "asc" },
      },
    },
  });

  if (!project) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  const safeParse = <T>(raw: string | null | undefined, fallback: T): T => {
    if (!raw) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  };

  return NextResponse.json(
    {
      projectId: project.id,
      projectName: project.name,
      inputMode: project.inputMode,
      workspaceTopology: project.workspaceTopology,
      description: project.description,
      architectureInput: safeParse(project.architectureInputJson, null),
      language: project.programmingLanguage,
      cloud: project.deployTarget,
      dbPlatform: project.dbPlatform,
      projectScope: project.projectScope,
      autopilot: project.autopilot,
      vcsRepoUrl: project.vcsRepoUrl,
      prUrl: project.prUrl,
      previewUrl: project.previewUrl,
      createdByUserId: project.createdByUserId,
      prApprovedBy: project.prApprovedBy,
      prApprovedAt: project.prApprovedAt,
      budgetUsd: project.budgetUsd,
      createdAt: project.createdAt,
      status: project.agentRun?.status || "PLANNING",
      workflowRunId: project.agentRun?.workflowRunId || null,
      costInfo: safeParse(project.agentRun?.costJson, { promptTokens: 0, completionTokens: 0, costUSD: 0 }),
      contract: safeParse(project.agentRun?.contractJson, null),
      verificationReport: safeParse(project.agentRun?.verificationJson, null),
      checkpoint: safeParse(project.agentRun?.checkpointJson, null),
      logs: safeParse(project.agentRun?.logsJson, []),
      files: project.files,
    },
    { headers: { ETag: etag, "Cache-Control": "no-cache" } }
  );
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuthOrApiToken(request, ["admin", "developer", "user"]);
  if ("errorResponse" in auth) return auth.errorResponse;

  const { id } = await context.params;
  if (!isValidProjectId(id)) {
    return NextResponse.json({ error: "Invalid project ID." }, { status: 400 });
  }

  const project = await prisma.project.findUnique({ where: { id } });
  if (!project || (auth.user.role !== "admin" && project.tenantId !== auth.user.tenantId)) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  await prisma.project.delete({ where: { id } });
  await recordAuditLog({
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: "DELETE_PROJECT",
    resourceType: "project",
    resourceId: id,
    request,
  });
  return NextResponse.json({ success: true });
}
