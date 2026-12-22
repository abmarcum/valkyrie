import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requireAuthOrApiToken } from "@/lib/auth";
import { isValidProjectId } from "@/lib/codegen/path-safety";
import { loadSettings } from "@/lib/settings";
import { appendRunLog, loadAllProjectFiles } from "@/lib/codegen/workspace-store";
import { buildVerificationScorecard } from "@/lib/codegen/security-scan";
import { pushFilesAndCreatePr } from "@/lib/delivery/github-api";
import { enforceRateLimit } from "@/lib/rate-limit";
import { recordAuditLog } from "@/lib/audit";

const schema = z.object({
  repoUrl: z.string().trim().max(300).optional(),
  openPullRequest: z.boolean().default(true),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuthOrApiToken(request, ["admin", "developer", "user"]);
  if ("errorResponse" in auth) return auth.errorResponse;

  const limited = await enforceRateLimit(request, "create-pr", 10, 60, auth.user.id);
  if (limited) return limited;

  const { id } = await context.params;
  if (!isValidProjectId(id)) {
    return NextResponse.json({ error: "Invalid project ID." }, { status: 400 });
  }

  const project = await prisma.project.findUnique({ where: { id } });
  if (!project || (auth.user.role !== "admin" && project.tenantId !== auth.user.tenantId)) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  const raw = await request.json().catch(() => ({}));
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid PR request payload." }, { status: 400 });
  }

  const targetRepo = parsed.data.repoUrl || project.vcsRepoUrl || "";
  if (!targetRepo) {
    return NextResponse.json(
      { error: "Provide a GitHub repository URL (https://github.com/owner/repo)." },
      { status: 400 }
    );
  }

  const settings = await loadSettings();

  // Two-person governance gate for regulated compliance frameworks (HIPAA, PCI-DSS, FedRAMP)
  if (settings.requireTwoPersonPr && project.architectureInputJson) {
    try {
      const ea = JSON.parse(project.architectureInputJson) as { complianceFrameworks?: string[] };
      const regulated = (ea.complianceFrameworks || []).filter((f) =>
        ["HIPAA", "PCI-DSS", "FedRAMP"].includes(f)
      );
      if (regulated.length > 0 && !project.prApprovedBy) {
        return NextResponse.json(
          {
            error: `Two-person PR release approval required for regulated compliance (${regulated.join(", ")}). Have a second reviewer or admin click "Peer-Approve PR Release" first.`,
            requiresPeerApproval: true,
          },
          { status: 403 }
        );
      }
    } catch {
      // ignore malformed JSON
    }
  }

  const files = await loadAllProjectFiles(id);
  const scorecard = buildVerificationScorecard(files, { language: project.programmingLanguage });

  const prBody = [
    `## Valkyrie Enterprise Delivery`,
    `**Project:** ${project.name} (\`${project.programmingLanguage}\` / \`${project.deployTarget}\`)`,
    `**Input Mode:** ${project.inputMode === "enterprise_architecture" ? "Enterprise Architecture Specification" : "One-Shot Prompt"}`,
    "",
    "### Verification Summary",
    `- **OWASP Static Scan:** ${scorecard.security.status.toUpperCase()} (${scorecard.security.highCount} high, ${scorecard.security.mediumCount} medium)`,
    `- **Files Included:** ${files.length}`,
    "",
    "_Delivered via GitHub Git Data API from Valkyrie (Vercel-Native)._",
  ].join("\n");

  const result = await pushFilesAndCreatePr({
    repoUrl: targetRepo,
    token: settings.githubToken,
    branchName: `valkyrie/${id}`,
    commitMessage: `feat(valkyrie): synthesize ${project.name}`,
    prTitle: `[Valkyrie] ${project.name}`,
    prBody,
    files,
    openPullRequest: parsed.data.openPullRequest,
  });

  if (result.success) {
    await prisma.project.update({
      where: { id },
      data: {
        vcsRepoUrl: targetRepo,
        ...(result.prUrl ? { prUrl: result.prUrl } : {}),
      },
    });
    await appendRunLog(id, "GitHub Delivery", result.message, "success");
    await recordAuditLog({
      actorId: auth.user.id,
      actorEmail: auth.user.email,
      action: "PUSH_GITHUB_PR",
      resourceType: "project",
      resourceId: id,
      metadata: { repoUrl: targetRepo, prUrl: result.prUrl, branch: result.branch },
      request,
    });
    return NextResponse.json(result);
  }

  await appendRunLog(id, "GitHub Delivery", result.message, "warning");
  return NextResponse.json(result, { status: 400 });
}
