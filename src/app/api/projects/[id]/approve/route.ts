import { NextResponse } from "next/server";
import { resumeHook } from "workflow/api";
import { prisma } from "@/lib/db";
import { requireAuthOrApiToken } from "@/lib/auth";
import { isValidProjectId } from "@/lib/codegen/path-safety";
import { appendRunLog } from "@/lib/codegen/workspace-store";
import { enforceRateLimit } from "@/lib/rate-limit";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuthOrApiToken(request, ["admin", "developer", "user"]);
  if ("errorResponse" in auth) return auth.errorResponse;

  const limited = await enforceRateLimit(request, "approve-run", 15, 60, auth.user.id);
  if (limited) return limited;

  const { id } = await context.params;
  if (!isValidProjectId(id)) {
    return NextResponse.json({ error: "Invalid project ID." }, { status: 400 });
  }

  const project = await prisma.project.findUnique({
    where: { id },
    select: { tenantId: true },
  });
  if (!project || (auth.user.role !== "admin" && project.tenantId !== auth.user.tenantId)) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  // Atomic compare-and-swap prevents duplicate hook resumes from rapid double-clicks
  const claimed = await prisma.agentRun.updateMany({
    where: { projectId: id, status: "AWAITING_APPROVAL" },
    data: { status: "GENERATING" },
  });
  if (claimed.count === 0) {
    return NextResponse.json(
      { error: "Project is not currently awaiting approval." },
      { status: 409 }
    );
  }

  try {
    await appendRunLog(
      id,
      "System",
      `Architecture approved by ${auth.user.username}. Resuming durable workflow...`,
      "info"
    );
    await resumeHook(`approval:${id}`, { action: "approve" });
    return NextResponse.json({ success: true, status: "GENERATING" });
  } catch (err) {
    console.error("[ApproveRun] Error resuming hook:", err);
    // Revert status if hook resume failed
    await prisma.agentRun.updateMany({
      where: { projectId: id, status: "GENERATING" },
      data: { status: "AWAITING_APPROVAL" },
    });
    return NextResponse.json(
      { error: "Failed to resume workflow approval hook." },
      { status: 500 }
    );
  }
}
