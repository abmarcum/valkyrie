import { NextResponse } from "next/server";
import { z } from "zod";
import { start } from "workflow/api";
import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import { isValidProjectId } from "@/lib/codegen/path-safety";
import { iterateEnterpriseAppWorkflow } from "@/workflows/iterate-app";

const schema = z.object({
  instruction: z.string().trim().min(5, "Describe the feature or bug fix to apply.").max(8000),
  createPr: z.boolean().default(false),
});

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

  const busyStatuses = new Set(["PLANNING", "GENERATING", "AUDITING", "VERIFYING", "DOCUMENTING"]);
  if (project.agentRun && busyStatuses.has(project.agentRun.status)) {
    return NextResponse.json(
      { error: `A pipeline step is already in progress (${project.agentRun.status}).` },
      { status: 409 }
    );
  }

  const raw = await request.json().catch(() => null);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message || "Invalid instruction." }, { status: 400 });
  }

  const wf = await start(iterateEnterpriseAppWorkflow, [
    id,
    parsed.data.instruction,
    parsed.data.createPr,
  ]);

  return NextResponse.json({ success: true, workflowRunId: wf.runId, status: "GENERATING" }, { status: 202 });
}
