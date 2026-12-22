import { NextResponse } from "next/server";
import { resumeHook } from "workflow/api";
import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import { isValidProjectId } from "@/lib/codegen/path-safety";
import { appendRunLog } from "@/lib/codegen/workspace-store";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = requireAuth(request, ["admin", "developer", "user"]);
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
  if (project.agentRun?.status !== "AWAITING_APPROVAL") {
    return NextResponse.json(
      { error: `Project is currently in status '${project.agentRun?.status}', not AWAITING_APPROVAL.` },
      { status: 409 }
    );
  }

  try {
    await appendRunLog(id, "System", `Architecture approved by ${auth.user.username}. Resuming durable workflow...`, "info", "GENERATING");
    await resumeHook(`approval:${id}`, { action: "approve" });
    return NextResponse.json({ success: true, status: "GENERATING" });
  } catch (err) {
    console.error("[ApproveRun] Error resuming hook:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to resume workflow approval hook." },
      { status: 500 }
    );
  }
}
