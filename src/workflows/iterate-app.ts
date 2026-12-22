import { markRunStatusStep, runIterationStep } from "./steps";

/**
 * Durable Vercel Workflow for surgical post-generation follow-up iterations.
 */
export async function iterateEnterpriseAppWorkflow(
  projectId: string,
  instruction: string,
  createPr: boolean = false
) {
  "use workflow";

  try {
    const result = await runIterationStep({ projectId, instruction, createPr });
    return { status: "ACTIVE", ...result };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await markRunStatusStep(
      projectId,
      "ACTIVE",
      "Iteration Agent",
      `Follow-up iteration error: ${msg.slice(0, 300)}`,
      "error"
    );
    return { status: "FAILED", error: msg };
  }
}
