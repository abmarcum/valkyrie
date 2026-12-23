import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuthOrApiToken } from "@/lib/auth";
import { isValidProjectId } from "@/lib/codegen/path-safety";
import { loadSettings } from "@/lib/settings";
import { loadAllProjectFiles, appendRunLog } from "@/lib/codegen/workspace-store";
import { buildVerificationScorecard } from "@/lib/codegen/security-scan";
import { runSandboxVerification } from "@/lib/delivery/sandbox";
import { enforceRateLimit } from "@/lib/rate-limit";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuthOrApiToken(request, ["admin", "developer", "user"]);
  if ("errorResponse" in auth) return auth.errorResponse;

  const limited = await enforceRateLimit(request, "verify-run", 10, 60, auth.user.id);
  if (limited) return limited;

  const { id } = await context.params;
  if (!isValidProjectId(id)) {
    return NextResponse.json({ error: "Invalid project ID." }, { status: 400 });
  }

  const project = await prisma.project.findUnique({ where: { id } });
  if (!project || (auth.user.role !== "admin" && project.tenantId !== auth.user.tenantId)) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  const settings = await loadSettings();
  const files = await loadAllProjectFiles(id);

  const sandboxRes = await runSandboxVerification({
    language: project.programmingLanguage,
    files,
    enabled: settings.sandboxEnabled,
  });

  const errorPreview =
    sandboxRes.errors.length > 0 ? ` — ${sandboxRes.errors[0].replace(/\s+/g, " ").slice(0, 180)}` : "";

  const scorecard = buildVerificationScorecard(files, {
    language: project.programmingLanguage,
    buildStatus: !sandboxRes.executed ? "pending" : sandboxRes.buildPassed ? "pass" : "fail",
    buildSummary:
      sandboxRes.executed && !sandboxRes.buildPassed
        ? `${sandboxRes.buildSummary}${errorPreview}`
        : sandboxRes.buildSummary,
    testStatus: !sandboxRes.executed ? "pending" : sandboxRes.testsPassed ? "pass" : "fail",
    testSummary:
      sandboxRes.executed && sandboxRes.buildPassed && !sandboxRes.testsPassed
        ? `${sandboxRes.testSummary}${errorPreview}`
        : sandboxRes.testSummary,
    smokeStatus: sandboxRes.smokeStatus,
    smokeSummary: sandboxRes.smokeSummary,
    smokeEndpoint: sandboxRes.smokeEndpoint,
    smokeStatusCode: sandboxRes.smokeStatusCode,
  });

  await prisma.agentRun.update({
    where: { projectId: id },
    data: { verificationJson: JSON.stringify(scorecard) },
  });

  await appendRunLog(
    id,
    "QA Verification",
    sandboxRes.executed
      ? `On-demand Sandbox verification: Build=${scorecard.build.status}, Tests=${scorecard.tests.status}, Smoke=${scorecard.smoke?.status || "skipped"}, OWASP=${scorecard.security.status}.`
      : `On-demand OWASP security scan complete: ${scorecard.security.highCount} high, ${scorecard.security.mediumCount} medium finding(s).`,
    scorecard.overallStatus === "fail" ? "warning" : "success"
  );

  return NextResponse.json({
    success: true,
    verificationReport: scorecard,
    sandboxLogs: sandboxRes.logs,
    sandboxErrors: sandboxRes.errors,
  });
}
