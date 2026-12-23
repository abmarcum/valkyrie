import { createHook } from "workflow";
import {
  generateSreAndDocsStep,
  markRunStatusStep,
  prepareScaffoldsStep,
  runCodeReviewAndComplianceStep,
  runPlanningContractStep,
  runPlanningPrdStep,
  runPlanningSpecsStep,
  runSecurityAuditStep,
  runVerificationStep,
  synthesizeWaveStep,
} from "./steps";

export interface ApprovalHookPayload {
  action: "approve" | "cancel";
}

/**
 * Durable Vercel Workflow orchestrating full enterprise application generation:
 * Planning (EA ADR + PRD + Arch + OpenAPI 3.1 + DB + UI + Threat Model + DAG Contract)
 * -> Optional Human Approval Gate (skipped in Autopilot mode; 0 compute cost while suspended)
 * -> Role-Specialized Topological DAG Waves
 * -> Principal Code Reviewer + Compliance Auditor
 * -> OWASP Security Audit & Surgical Remediation
 * -> Verification Scorecard + Optional Vercel Sandbox Build/Tests
 * -> Code-Grounded SRE IaC, Observability/FinOps, and Documentation.
 */
export async function generateEnterpriseAppWorkflow(projectId: string) {
  "use workflow";

  try {
    // 1. Atomic, checkpointed Planning steps (each with its own fresh Fluid Compute window)
    const prdStep = await runPlanningPrdStep(projectId);
    if (!prdStep.ok) {
      return { status: prdStep.budgetExceeded ? "BUDGET_EXCEEDED" : "CANCELLED" };
    }
    const specsStep = await runPlanningSpecsStep(projectId);
    if (!specsStep.ok) {
      return { status: specsStep.budgetExceeded ? "BUDGET_EXCEEDED" : "CANCELLED" };
    }
    const plan = await runPlanningContractStep(projectId);
    if (!plan.ok) {
      return { status: plan.budgetExceeded ? "BUDGET_EXCEEDED" : "CANCELLED" };
    }

    // 2. Durable Human-in-the-Loop Approval Gate (bypassed cleanly in Autopilot mode)
    if (!plan.autopilot) {
      const approvalHook = createHook<ApprovalHookPayload>({
        token: `approval:${projectId}`,
      });
      const decision = await approvalHook;

      if (decision.action !== "approve") {
        await markRunStatusStep(projectId, "CANCELLED", "System", "Generation cancelled during spec review.", "warning");
        return { status: "CANCELLED" };
      }
    }

    // 3. Deterministic scaffolds & latest contract waves
    const { waves, moduleName, sharedContracts } = await prepareScaffoldsStep(projectId);

    // 4. Role-Specialized Topological Wave-by-Wave Code Synthesis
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

    // 5. Principal Code Reviewer (Static Quality Gates + Surgical Fixes) & Compliance Auditor
    await runCodeReviewAndComplianceStep(projectId);

    // 6. OWASP Security Audit & Surgical Remediation
    await runSecurityAuditStep(projectId);

    // 7. Verification Scorecard & Optional Vercel Sandbox Build/Tests
    await runVerificationStep(projectId);

    // 8. Code-Grounded SRE IaC, Observability/FinOps, CI/CD, README & .env.example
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
