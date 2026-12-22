import { NextResponse } from "next/server";
import { resumeHook } from "workflow/api";
import { prisma } from "@/lib/db";
import { requireAuthOrApiToken } from "@/lib/auth";
import { isValidProjectId } from "@/lib/codegen/path-safety";
import { appendRunLog } from "@/lib/codegen/workspace-store";

export async function POST(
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
    include: { agentRun: true },
  });
  if (!project || (auth.user.role !== "admin" && project.tenantId !== auth.user.tenantId)) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  await appendRunLog(id, "System", `Run cancelled by ${auth.user.username}.`, "warning", "CANCELLED");

  // If currently suspended at approval hook, wake it cleanly with cancel decision
  if (project.agentRun?.status === "AWAITING_APPROVAL") {
    await resumeHook(`approval:${id}`, { action: "cancel" }).catch(() => {});
  }

  return NextResponse.json({ success: true, status: "CANCELLED" });
}
