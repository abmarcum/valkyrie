import {
  generateSreAndDocsStep,
  loadResumePlanStep,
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

/**
 * Durable Vercel Workflow to resume a BUDGET_EXCEEDED, FAILED, or CANCELLED run
 * from its last completed topological wave without regenerating completed modules.
 */
export async function resumeEnterpriseAppWorkflow(projectId: string) {
  "use workflow";

  try {
    const resumePlan = await loadResumePlanStep(projectId);

    if (!resumePlan.hasContract) {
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
    }

    const { waves, moduleName, sharedContracts } = resumePlan.hasContract
      ? resumePlan
      : await prepareScaffoldsStep(projectId);

    const completedSet = new Set(resumePlan.completedWaves);

    for (let i = 0; i < waves.length; i++) {
      if (completedSet.has(i)) continue;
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

    await runCodeReviewAndComplianceStep(projectId);
    await runSecurityAuditStep(projectId);
    await runVerificationStep(projectId);
    await generateSreAndDocsStep(projectId);

    return { status: "ACTIVE" };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await markRunStatusStep(
      projectId,
      "FAILED",
      "System",
      `Resume halted with error: ${msg.slice(0, 350)}`,
      "error"
    );
    return { status: "FAILED", error: msg };
  }
}
