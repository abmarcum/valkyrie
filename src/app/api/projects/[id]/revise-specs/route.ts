import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requireAuthOrApiToken } from "@/lib/auth";
import { isValidProjectId } from "@/lib/codegen/path-safety";
import { runSpecRevisionStep } from "@/workflows/steps";
import { enforceRateLimit } from "@/lib/rate-limit";

const schema = z.object({
  feedback: z.string().trim().min(5, "Please describe the specification changes needed.").max(8000),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuthOrApiToken(request, ["admin", "developer", "user"]);
  if ("errorResponse" in auth) return auth.errorResponse;

  const limited = await enforceRateLimit(request, "revise-specs", 10, 60, auth.user.id);
  if (limited) return limited;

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
      { error: "Spec revisions are only available while paused at AWAITING_APPROVAL." },
      { status: 409 }
    );
  }

  const raw = await request.json().catch(() => null);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message || "Invalid feedback." }, { status: 400 });
  }

  try {
    const result = await runSpecRevisionStep(id, parsed.data.feedback);
    return NextResponse.json({ success: true, ...result });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Spec revision failed." },
      { status: 500 }
    );
  }
}
