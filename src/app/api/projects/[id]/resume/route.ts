import { NextResponse } from "next/server";
import { z } from "zod";
import { start } from "workflow/api";
import { prisma } from "@/lib/db";
import { requireAuthOrApiToken } from "@/lib/auth";
import { loadSettings } from "@/lib/settings";
import { isValidProjectId } from "@/lib/codegen/path-safety";
import { resumeEnterpriseAppWorkflow } from "@/workflows/resume-app";
import { enforceRateLimit } from "@/lib/rate-limit";
import { recordAuditLog } from "@/lib/audit";

const schema = z.object({
  newBudgetUsd: z.number().min(0).max(10_000).optional(),
});

const RESUMABLE_STATUSES = ["BUDGET_EXCEEDED", "FAILED", "CANCELLED"];

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuthOrApiToken(request, ["admin", "developer", "user"]);
  if ("errorResponse" in auth) return auth.errorResponse;

  const limited = await enforceRateLimit(request, "resume-run", 10, 60, auth.user.id);
  if (limited) return limited;

  const { id } = await context.params;
  if (!isValidProjectId(id)) {
    return NextResponse.json({ error: "Invalid project ID." }, { status: 400 });
  }

  const project = await prisma.project.findUnique({
    where: { id },
    select: { tenantId: true, budgetUsd: true },
  });
  if (!project || (auth.user.role !== "admin" && project.tenantId !== auth.user.tenantId)) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  const raw = await request.json().catch(() => ({}));
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid resume payload." }, { status: 400 });
  }

  if (typeof parsed.data.newBudgetUsd === "number") {
    const settings = await loadSettings();
    const maxNonAdminBudget = Math.max(project.budgetUsd ?? 0, settings.defaultRunBudgetUsd);
    if (auth.user.role !== "admin" && parsed.data.newBudgetUsd > maxNonAdminBudget) {
      return NextResponse.json(
        {
          error: `Only admins can raise run budget above $${maxNonAdminBudget.toFixed(2)}.`,
        },
        { status: 403 }
      );
    }
    await prisma.project.update({
      where: { id },
      data: { budgetUsd: parsed.data.newBudgetUsd },
    });
  }

  const claimed = await prisma.agentRun.updateMany({
    where: { projectId: id, status: { in: RESUMABLE_STATUSES } },
    data: { status: "GENERATING" },
  });
  if (claimed.count === 0) {
    return NextResponse.json(
      { error: "Only BUDGET_EXCEEDED, FAILED, or CANCELLED runs can be resumed from checkpoint." },
      { status: 409 }
    );
  }

  try {
    const wf = await start(resumeEnterpriseAppWorkflow, [id]);
    await prisma.agentRun.update({
      where: { projectId: id },
      data: { workflowRunId: wf.runId },
    });
    await recordAuditLog({
      actorId: auth.user.id,
      actorEmail: auth.user.email,
      action: "RESUME_CHECKPOINT",
      resourceType: "project",
      resourceId: id,
      metadata: { newBudgetUsd: parsed.data.newBudgetUsd },
      request,
    });
    return NextResponse.json({ success: true, workflowRunId: wf.runId, status: "GENERATING" });
  } catch (err) {
    console.error("[ResumeRun] Failed to start workflow:", err);
    return NextResponse.json({ error: "Failed to resume workflow." }, { status: 500 });
  }
}
