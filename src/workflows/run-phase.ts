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

export type PhaseId =
  | "PLANNING"
  | "GENERATING"
  | "REVIEWING"
  | "AUDITING"
  | "VERIFYING"
  | "DOCUMENTING";

const PHASE_ORDER: PhaseId[] = [
  "PLANNING",
  "GENERATING",
  "REVIEWING",
  "AUDITING",
  "VERIFYING",
  "DOCUMENTING",
];

/**
 * Durable workflow to restart a single phase or continue from a chosen phase
 * through completion.
 */
export async function runPhaseWorkflow(
  projectId: string,
  startPhase: PhaseId,
  mode: "single" | "continue",
  forceRestart: boolean = false
) {
  "use workflow";

  const startIdx = PHASE_ORDER.indexOf(startPhase);
  const phasesToRun =
    startIdx < 0
      ? []
      : mode === "continue"
        ? PHASE_ORDER.slice(startIdx)
        : [PHASE_ORDER[startIdx]];

  try {
    for (const phase of phasesToRun) {
      if (phase === "PLANNING") {
        const prdStep = await runPlanningPrdStep(projectId, forceRestart);
        if (!prdStep.ok) {
          return { status: prdStep.budgetExceeded ? "BUDGET_EXCEEDED" : "CANCELLED" };
        }
        const specsStep = await runPlanningSpecsStep(projectId, forceRestart);
        if (!specsStep.ok) {
          return { status: specsStep.budgetExceeded ? "BUDGET_EXCEEDED" : "CANCELLED" };
        }
        const plan = await runPlanningContractStep(projectId);
        if (!plan.ok) {
          return { status: plan.budgetExceeded ? "BUDGET_EXCEEDED" : "CANCELLED" };
        }
        if (mode === "single") {
          await markRunStatusStep(
            projectId,
            "AWAITING_APPROVAL",
            "System",
            "Planning complete. Review specs or continue to code generation.",
            "info"
          );
          return { status: "AWAITING_APPROVAL" };
        }
      } else if (phase === "GENERATING") {
        const resumePlan = await loadResumePlanStep(projectId);
        const { waves, moduleName, sharedContracts } =
          !forceRestart && resumePlan.hasContract
            ? resumePlan
            : await prepareScaffoldsStep(projectId);

        const completedSet = forceRestart ? new Set<number>() : new Set(resumePlan.completedWaves);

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
      } else if (phase === "REVIEWING") {
        await runCodeReviewAndComplianceStep(projectId);
      } else if (phase === "AUDITING") {
        await runSecurityAuditStep(projectId);
      } else if (phase === "VERIFYING") {
        await runVerificationStep(projectId);
      } else if (phase === "DOCUMENTING") {
        await generateSreAndDocsStep(projectId);
      }
    }

    // Ensure final status returns cleanly to ACTIVE when running an earlier single phase
    if (!phasesToRun.includes("DOCUMENTING")) {
      await markRunStatusStep(
        projectId,
        "ACTIVE",
        "System",
        `Phase ${startPhase} completed.`,
        "success"
      );
    }

    return { status: "ACTIVE" };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await markRunStatusStep(
      projectId,
      "FAILED",
      "System",
      `Phase ${startPhase} failed: ${msg.slice(0, 350)}`,
      "error"
    );
    return { status: "FAILED", error: msg };
  }
}
