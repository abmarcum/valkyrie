import { NextResponse } from "next/server";
import { z } from "zod";
import { start } from "workflow/api";
import { prisma } from "@/lib/db";
import { requireAuthOrApiToken } from "@/lib/auth";
import { isValidProjectId } from "@/lib/codegen/path-safety";
import { iterateEnterpriseAppWorkflow } from "@/workflows/iterate-app";
import { enforceRateLimit } from "@/lib/rate-limit";

const schema = z.object({
  instruction: z.string().trim().min(5, "Describe the feature or bug fix to apply.").max(8000),
  createPr: z.boolean().default(false),
});

const BUSY_STATUSES = [
  "PLANNING",
  "AWAITING_APPROVAL",
  "GENERATING",
  "REVIEWING",
  "AUDITING",
  "VERIFYING",
  "DOCUMENTING",
];

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuthOrApiToken(request, ["admin", "developer", "user"]);
  if ("errorResponse" in auth) return auth.errorResponse;

  const limited = await enforceRateLimit(request, "iterate-run", 15, 60, auth.user.id);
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
      { error: parsed.error.issues[0]?.message || "Invalid instruction." },
      { status: 400 }
    );
  }

  // Atomic lock via compare-and-swap so overlapping iterations cannot corrupt workspace files
  const claimed = await prisma.agentRun.updateMany({
    where: { projectId: id, status: { notIn: BUSY_STATUSES } },
    data: { status: "GENERATING" },
  });
  if (claimed.count === 0) {
    return NextResponse.json(
      { error: "A pipeline step is already in progress or awaiting approval." },
      { status: 409 }
    );
  }

  try {
    const wf = await start(iterateEnterpriseAppWorkflow, [
      id,
      parsed.data.instruction,
      parsed.data.createPr,
    ]);
    return NextResponse.json({ success: true, workflowRunId: wf.runId, status: "GENERATING" }, { status: 202 });
  } catch (err) {
    console.error("[IterateRun] Failed to start workflow:", err);
    await prisma.agentRun.updateMany({
      where: { projectId: id, status: "GENERATING" },
      data: { status: "ACTIVE" },
    });
    return NextResponse.json({ error: "Failed to start follow-up iteration." }, { status: 500 });
  }
}
