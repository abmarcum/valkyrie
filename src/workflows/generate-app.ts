import { createHook } from "workflow";
import {
  generateSreAndDocsStep,
  markRunStatusStep,
  prepareScaffoldsStep,
  runPlanningStageStep,
  runSecurityAuditStep,
  runVerificationStep,
  synthesizeWaveStep,
} from "./steps";

export interface ApprovalHookPayload {
  action: "approve" | "cancel";
}

/**
 * Durable Vercel Workflow orchestrating full enterprise application generation:
 * Planning -> Human Approval Gate (zero-cost suspension) -> Topological DAG Waves
 * -> OWASP Audit & Self-Healing -> Optional Vercel Sandbox QA -> SRE IaC & Docs.
 */
export async function generateEnterpriseAppWorkflow(projectId: string) {
  "use workflow";

  try {
    // 1. Planning & Architecture Contract
    const plan = await runPlanningStageStep(projectId);
    if (!plan.ok) {
      return { status: plan.budgetExceeded ? "BUDGET_EXCEEDED" : "CANCELLED" };
    }

    // 2. Durable Human-in-the-Loop Approval Gate (0 compute cost while suspended)
    const approvalHook = createHook<ApprovalHookPayload>({
      token: `approval:${projectId}`,
    });
    const decision = await approvalHook;

    if (decision.action !== "approve") {
      await markRunStatusStep(projectId, "CANCELLED", "System", "Generation cancelled during spec review.", "warning");
      return { status: "CANCELLED" };
    }

    // 3. Deterministic scaffolds & latest contract waves
    const { waves, moduleName, sharedContracts } = await prepareScaffoldsStep(projectId);

    // 4. Topological Wave-by-Wave Code Synthesis
    for (let i = 0; i < waves.length; i++) {
      const waveRes = await synthesizeWaveStep({
        projectId,
        waveIndex: i,
        totalWaves: waves.length,
        waveFiles: waves[i],
        moduleName,
        sharedContracts,
      });
      if (!waveRes.ok) {
        return { status: waveRes.budgetExceeded ? "BUDGET_EXCEEDED" : "CANCELLED" };
      }
    }

    // 5. OWASP Security Audit & Surgical Remediation
    await runSecurityAuditStep(projectId);

    // 6. Verification Scorecard & Optional Vercel Sandbox Build/Tests
    await runVerificationStep(projectId);

    // 7. SRE IaC, CI/CD, README & OpenAPI Documentation
    await generateSreAndDocsStep(projectId);

    return { status: "ACTIVE" };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg === "RUN_CANCELLED") {
      await markRunStatusStep(projectId, "CANCELLED", "System", "Pipeline cancelled by user.", "warning");
      return { status: "CANCELLED" };
    }
    await markRunStatusStep(
      projectId,
      "FAILED",
      "System",
      `Pipeline halted with error: ${msg.slice(0, 350)}`,
      "error"
    );
    return { status: "FAILED", error: msg };
  }
}
