import fs from "fs";
import path from "path";
import { runStaticSecurityScan, type SecurityFinding } from "../codegen/sandboxTools";

export interface PipelineCheckpoint {
  phase: "PLANNING" | "AWAITING_APPROVAL" | "GENERATING" | "AUDITING" | "DOCUMENTING" | "QA_LOOP" | "ACTIVE";
  completedWaves: number[];
  completedFiles: string[];
  language: string;
  cloud: string;
  dbPlatform?: string;
  updatedAt: string;
}

export interface VerificationScorecard {
  overallStatus: "pass" | "warn" | "fail" | "pending";
  security: {
    status: "pass" | "warn" | "fail";
    highCount: number;
    mediumCount: number;
    findings: SecurityFinding[];
  };
  build: {
    status: "pass" | "fail" | "pending";
    summary: string;
  };
  tests: {
    status: "pass" | "fail" | "pending";
    summary: string;
  };
  updatedAt: string;
}

export interface BudgetCheckResult {
  allowed: boolean;
  reason?: string;
  remainingRunUsd?: number;
  remainingTenantUsd?: number;
}

function getCheckpointPath(projectDir: string): string {
  return path.join(projectDir, ".valkyrie", "checkpoint.json");
}

export function saveCheckpoint(projectDir: string, checkpoint: PipelineCheckpoint): void {
  try {
    const metaDir = path.join(projectDir, ".valkyrie");
    fs.mkdirSync(metaDir, { recursive: true });
    fs.writeFileSync(getCheckpointPath(projectDir), JSON.stringify(checkpoint, null, 2), "utf-8");
  } catch {
    // Non-fatal if workspace is not yet initialized
  }
}

export function loadCheckpoint(projectDir: string, dbCheckpointJson?: string | null): PipelineCheckpoint | null {
  if (dbCheckpointJson) {
    try {
      const parsed = JSON.parse(dbCheckpointJson);
      if (parsed && typeof parsed.phase === "string") {
        return parsed as PipelineCheckpoint;
      }
    } catch { }
  }
  try {
    const cpPath = getCheckpointPath(projectDir);
    if (!fs.existsSync(cpPath)) return null;
    const parsed = JSON.parse(fs.readFileSync(cpPath, "utf-8"));
    if (parsed && typeof parsed.phase === "string") {
      return parsed as PipelineCheckpoint;
    }
  } catch { }
  return null;
}

export function checkBudgetGuard(params: {
  currentRunCostUsd: number;
  runBudgetUsd?: number | null;
  tenantMonthlySpendUsd?: number;
  tenantMonthlyBudgetUsd?: number | null;
}): BudgetCheckResult {
  const { currentRunCostUsd, runBudgetUsd, tenantMonthlySpendUsd = 0, tenantMonthlyBudgetUsd } = params;

  if (typeof runBudgetUsd === "number" && runBudgetUsd > 0 && currentRunCostUsd >= runBudgetUsd) {
    return {
      allowed: false,
      reason: `Run cost ($${currentRunCostUsd.toFixed(4)}) reached configured run budget cap ($${runBudgetUsd.toFixed(2)}).`,
      remainingRunUsd: 0
    };
  }

  if (
    typeof tenantMonthlyBudgetUsd === "number" &&
    tenantMonthlyBudgetUsd > 0 &&
    tenantMonthlySpendUsd >= tenantMonthlyBudgetUsd
  ) {
    return {
      allowed: false,
      reason: `Tenant cumulative spend ($${tenantMonthlySpendUsd.toFixed(4)}) reached monthly budget cap ($${tenantMonthlyBudgetUsd.toFixed(2)}).`,
      remainingTenantUsd: 0
    };
  }

  return {
    allowed: true,
    remainingRunUsd: typeof runBudgetUsd === "number" && runBudgetUsd > 0
      ? Math.max(0, Number((runBudgetUsd - currentRunCostUsd).toFixed(4)))
      : undefined,
    remainingTenantUsd: typeof tenantMonthlyBudgetUsd === "number" && tenantMonthlyBudgetUsd > 0
      ? Math.max(0, Number((tenantMonthlyBudgetUsd - tenantMonthlySpendUsd).toFixed(4)))
      : undefined
  };
}

export function buildVerificationScorecard(
  projectDir: string,
  qaOverride?: { buildStatus?: "pass" | "fail" | "pending"; buildSummary?: string; testStatus?: "pass" | "fail" | "pending"; testSummary?: string }
): VerificationScorecard {
  const findings = fs.existsSync(projectDir) ? runStaticSecurityScan(projectDir) : [];
  const highCount = findings.filter((f) => f.severity === "high").length;
  const mediumCount = findings.filter((f) => f.severity === "medium").length;

  const securityStatus: "pass" | "warn" | "fail" =
    highCount > 0 ? "fail" : mediumCount > 0 ? "warn" : "pass";

  const buildStatus = qaOverride?.buildStatus || "pending";
  const testStatus = qaOverride?.testStatus || "pending";

  let overallStatus: VerificationScorecard["overallStatus"] = "pending";
  if (securityStatus === "fail" || buildStatus === "fail" || testStatus === "fail") {
    overallStatus = "fail";
  } else if (securityStatus === "warn") {
    overallStatus = "warn";
  } else if (buildStatus === "pass" && testStatus === "pass") {
    overallStatus = "pass";
  } else if (findings.length === 0 && buildStatus === "pending" && testStatus === "pending") {
    overallStatus = "pending";
  } else {
    overallStatus = "warn";
  }

  return {
    overallStatus,
    security: {
      status: securityStatus,
      highCount,
      mediumCount,
      findings: findings.slice(0, 40)
    },
    build: {
      status: buildStatus,
      summary: qaOverride?.buildSummary || (buildStatus === "pass" ? "Build verified" : "Awaiting build verification")
    },
    tests: {
      status: testStatus,
      summary: qaOverride?.testSummary || (testStatus === "pass" ? "All automated tests passed" : "Awaiting QA test execution")
    },
    updatedAt: new Date().toISOString()
  };
}
