import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuthOrApiToken } from "@/lib/auth";
import { isValidProjectId } from "@/lib/codegen/path-safety";
import { loadSettings } from "@/lib/settings";
import { appendRunLog, loadAllProjectFiles } from "@/lib/codegen/workspace-store";
import { deployWorkspacePreviewToVercel } from "@/lib/delivery/vercel-deploy";
import { enforceRateLimit } from "@/lib/rate-limit";
import { recordAuditLog } from "@/lib/audit";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuthOrApiToken(request, ["admin", "developer", "user"]);
  if ("errorResponse" in auth) return auth.errorResponse;

  const limited = await enforceRateLimit(request, "deploy-preview", 8, 60, auth.user.id);
  if (limited) return limited;

  const { id } = await context.params;
  if (!isValidProjectId(id)) {
    return NextResponse.json({ error: "Invalid project ID." }, { status: 400 });
  }

  const project = await prisma.project.findUnique({ where: { id } });
  if (!project || (auth.user.role !== "admin" && project.tenantId !== auth.user.tenantId)) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  const settings = await loadSettings();
  const files = await loadAllProjectFiles(id);

  const result = await deployWorkspacePreviewToVercel({
    projectName: project.name,
    files,
    token: settings.vercelDeployToken,
    teamId: settings.vercelTeamId || undefined,
  });

  if (result.success && result.previewUrl) {
    await prisma.project.update({
      where: { id },
      data: { previewUrl: result.previewUrl },
    });
    await appendRunLog(id, "Vercel Preview", result.message, "success");
    await recordAuditLog({
      actorId: auth.user.id,
      actorEmail: auth.user.email,
      action: "DEPLOY_PREVIEW",
      resourceType: "project",
      resourceId: id,
      metadata: { previewUrl: result.previewUrl, deploymentId: result.deploymentId },
      request,
    });
    return NextResponse.json(result);
  }

  await appendRunLog(id, "Vercel Preview", result.message, "warning");
  return NextResponse.json(result, { status: 400 });
}
