import { NextResponse } from "next/server";
import { z } from "zod";
import { start } from "workflow/api";
import { prisma } from "@/lib/db";
import { requireAuthOrApiToken } from "@/lib/auth";
import { isValidProjectId } from "@/lib/codegen/path-safety";
import { runPhaseWorkflow, type PhaseId } from "@/workflows/run-phase";
import { enforceRateLimit } from "@/lib/rate-limit";
import { recordAuditLog } from "@/lib/audit";

const BUSY_STATUSES = [
  "PLANNING",
  "GENERATING",
  "REVIEWING",
  "AUDITING",
  "VERIFYING",
  "DOCUMENTING",
];

const schema = z.object({
  phase: z.enum(["PLANNING", "GENERATING", "REVIEWING", "AUDITING", "VERIFYING", "DOCUMENTING"]),
  mode: z.enum(["single", "continue"]).default("single"),
  forceRestart: z.boolean().default(false),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuthOrApiToken(request, ["admin", "developer", "user"]);
  if ("errorResponse" in auth) return auth.errorResponse;

  const limited = await enforceRateLimit(request, "run-phase", 10, 60, auth.user.id);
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

  const raw = await request.json().catch(() => null);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid phase payload." },
      { status: 400 }
    );
  }

  const { phase, mode, forceRestart } = parsed.data;

  // Atomic compare-and-swap prevents overlapping runs
  const claimed = await prisma.agentRun.updateMany({
    where: { projectId: id, status: { notIn: BUSY_STATUSES } },
    data: { status: phase },
  });
  if (claimed.count === 0) {
    return NextResponse.json(
      { error: "A workflow phase is already running for this project." },
      { status: 409 }
    );
  }

  try {
    const wf = await start(runPhaseWorkflow, [id, phase as PhaseId, mode, forceRestart]);
    await prisma.agentRun.update({
      where: { projectId: id },
      data: { workflowRunId: wf.runId },
    });
    await recordAuditLog({
      actorId: auth.user.id,
      actorEmail: auth.user.email,
      action: "RUN_PHASE",
      resourceType: "project",
      resourceId: id,
      metadata: { phase, mode, forceRestart },
      request,
    });
    return NextResponse.json({
      success: true,
      workflowRunId: wf.runId,
      phase,
      mode,
      status: phase,
    });
  } catch (err) {
    console.error("[RunPhase] Failed to start workflow:", err);
    await prisma.agentRun.update({
      where: { projectId: id },
      data: { status: "FAILED" },
    });
    return NextResponse.json({ error: "Failed to start phase workflow." }, { status: 500 });
  }
}
