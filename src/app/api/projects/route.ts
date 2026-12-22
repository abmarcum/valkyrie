import { NextResponse } from "next/server";
import { z } from "zod";
import { start } from "workflow/api";
import { prisma } from "@/lib/db";
import { ensureBootstrapData, requireAuthOrApiToken } from "@/lib/auth";
import { loadSettings } from "@/lib/settings";
import { recordAuditLog } from "@/lib/audit";
import { generateEnterpriseAppWorkflow } from "@/workflows/generate-app";
import { extractGithubRepoPath, importGithubRepository } from "@/lib/delivery/github-api";
import { buildVerificationScorecard } from "@/lib/codegen/security-scan";
import { extractPublicSignatures, inferFileRole } from "@/lib/codegen/contracts";
import { bulkInsertProjectFiles } from "@/lib/codegen/workspace-store";
import { enforceRateLimit } from "@/lib/rate-limit";

const architectureInputSchema = z
  .object({
    systemName: z.string().max(200).optional(),
    businessDomain: z.string().max(300).optional(),
    architectureStyle: z
      .enum(["modular_monolith", "microservices", "event_driven", "serverless", "hexagonal"])
      .optional(),
    boundedContexts: z.string().max(4000).optional(),
    complianceFrameworks: z.array(z.string().max(40)).max(12).optional(),
    authStrategy: z.string().max(1000).optional(),
    slaTargets: z.string().max(1000).optional(),
    integrationPatterns: z.string().max(2000).optional(),
    dataGovernance: z.string().max(2000).optional(),
    attachedDocs: z
      .array(
        z.object({
          name: z.string().max(200),
          content: z.string().max(100_000),
        })
      )
      .max(6)
      .optional(),
  })
  .optional();

const createProjectSchema = z.object({
  projectName: z.string().trim().min(2, "Project name must be at least 2 characters.").max(120),
  inputMode: z.enum(["prompt", "enterprise_architecture", "import"]).default("prompt"),
  workspaceTopology: z.enum(["single_service", "monorepo"]).default("single_service"),
  description: z.string().max(40_000).default(""),
  architectureInput: architectureInputSchema,
  language: z.enum(["typescript", "go", "python", "java", "csharp", "cpp"]).default("typescript"),
  cloud: z.enum(["vercel", "aws", "gcp", "azure", "onprem"]).default("aws"),
  dbPlatform: z.enum(["postgresql", "mysql", "mongodb", "redis", "none"]).default("postgresql"),
  projectScope: z.enum(["small", "medium", "large"]).default("medium"),
  autopilot: z.boolean().default(false),
  vcsRepoUrl: z.string().trim().max(300).optional(),
  importRepoUrl: z.string().trim().max(300).optional(),
  budgetUsd: z.number().min(0).max(10_000).optional(),
  tenantId: z.string().optional(),
});

export async function GET(request: Request) {
  const auth = await requireAuthOrApiToken(request);
  if ("errorResponse" in auth) return auth.errorResponse;

  await ensureBootstrapData();
  const where = auth.user.role === "admin" ? {} : { tenantId: auth.user.tenantId };
  const projects = await prisma.project.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: 100,
    select: {
      id: true,
      name: true,
      inputMode: true,
      programmingLanguage: true,
      deployTarget: true,
      dbPlatform: true,
      projectScope: true,
      prUrl: true,
      createdAt: true,
      agentRun: {
        select: { status: true, costJson: true, updatedAt: true },
      },
      _count: { select: { files: true } },
    },
  });

  return NextResponse.json(
    projects.map((p) => {
      let costUSD = 0;
      if (p.agentRun?.costJson) {
        try {
          costUSD = Number(JSON.parse(p.agentRun.costJson).costUSD) || 0;
        } catch {
          costUSD = 0;
        }
      }
      return {
        id: p.id,
        name: p.name,
        inputMode: p.inputMode,
        description: "",
        language: p.programmingLanguage,
        cloud: p.deployTarget,
        dbPlatform: p.dbPlatform,
        projectScope: p.projectScope,
        prUrl: p.prUrl,
        status: p.agentRun?.status || "PLANNING",
        costUSD,
        fileCount: p._count.files,
        createdAt: p.createdAt,
      };
    })
  );
}

export async function POST(request: Request) {
  const auth = await requireAuthOrApiToken(request, ["admin", "developer", "user"]);
  if ("errorResponse" in auth) return auth.errorResponse;

  const limited = await enforceRateLimit(request, "create-project", 15, 60, auth.user.id);
  if (limited) return limited;

  await ensureBootstrapData();
  const raw = await request.json().catch(() => null);
  const parsed = createProjectSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid project request." },
      { status: 400 }
    );
  }

  const data = parsed.data;
  if (data.vcsRepoUrl && !extractGithubRepoPath(data.vcsRepoUrl)) {
    return NextResponse.json(
      { error: "Invalid vcsRepoUrl. Expected https://github.com/owner/repo" },
      { status: 400 }
    );
  }
  if (data.importRepoUrl && !extractGithubRepoPath(data.importRepoUrl)) {
    return NextResponse.json(
      { error: "Invalid importRepoUrl. Expected https://github.com/owner/repo" },
      { status: 400 }
    );
  }
  const settings = await loadSettings();
  const effectiveTenantId =
    auth.user.role === "admin" && data.tenantId ? data.tenantId : auth.user.tenantId;
  const effectiveBudget = data.budgetUsd ?? settings.defaultRunBudgetUsd;
  const projectId = `proj_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  try {
    // Brownfield GitHub Import Mode (pure HTTPS, no git CLI)
    if (data.inputMode === "import") {
      if (!data.importRepoUrl) {
        return NextResponse.json({ error: "importRepoUrl is required for GitHub repository import." }, { status: 400 });
      }
      const imported = await importGithubRepository({
        repoUrl: data.importRepoUrl,
        token: settings.githubToken || undefined,
      });
      if (!imported.success) {
        return NextResponse.json({ error: imported.message }, { status: 400 });
      }

      const indexSections = imported.files.map(
        (f) => `### ${f.path}\n${extractPublicSignatures(f.path, f.content)}`
      );
      const indexDoc = `# Imported Repository Architectural Index\n\nSource: ${data.importRepoUrl}\nFiles Indexed: ${imported.files.length}\n\n${indexSections.join("\n\n").slice(0, 24_000)}\n`;

      const scorecard = buildVerificationScorecard(imported.files, {
        language: imported.detectedLanguage,
      });

      await prisma.project.create({
        data: {
          id: projectId,
          name: data.projectName,
          inputMode: "import",
          description: data.description || `Imported from ${data.importRepoUrl}`,
          programmingLanguage: imported.detectedLanguage,
          deployTarget: data.cloud,
          dbPlatform: data.dbPlatform,
          projectScope: data.projectScope,
          vcsRepoUrl: data.vcsRepoUrl || data.importRepoUrl,
          budgetUsd: effectiveBudget,
          tenantId: effectiveTenantId,
          agentRun: {
            create: {
              status: "ACTIVE",
              logsJson: JSON.stringify([
                {
                  timestamp: new Date().toISOString(),
                  agent: "Repo Importer",
                  message: `${imported.message} Static OWASP scan: ${scorecard.security.highCount} high, ${scorecard.security.mediumCount} medium finding(s). Ready for surgical iterations or PR creation.`,
                  type: "success",
                },
              ]),
              verificationJson: JSON.stringify(scorecard),
            },
          },
        },
      });

      await bulkInsertProjectFiles({
        projectId,
        agent: "Repo Importer",
        files: [
          ...imported.files.map((f) => ({
            path: f.path,
            content: f.content,
            role: inferFileRole(f.path),
          })),
          {
            path: "docs/imported_context.md",
            content: indexDoc,
            role: "docs" as const,
          },
        ],
      });

      return NextResponse.json({ projectId, status: "ACTIVE" }, { status: 201 });
    }

    // Validate that at least one LLM provider API key is configured
    const hasAnyKey = Boolean(
      settings.anthropicApiKey || settings.googleApiKey || settings.openaiApiKey
    );
    if (!hasAnyKey) {
      return NextResponse.json(
        {
          error:
            "No LLM API key is configured. Add an Anthropic, Gemini, or OpenAI API key in /admin (or via environment variables) before starting a run.",
        },
        { status: 400 }
      );
    }

    if (!data.description.trim() && !data.architectureInput?.attachedDocs?.length && !data.architectureInput?.boundedContexts) {
      return NextResponse.json(
        { error: "Provide either a prompt description or Enterprise Architecture details/documents." },
        { status: 400 }
      );
    }

    await prisma.project.create({
      data: {
        id: projectId,
        name: data.projectName,
        inputMode: data.inputMode,
        workspaceTopology: data.workspaceTopology,
        description: data.description,
        architectureInputJson: data.architectureInput ? JSON.stringify(data.architectureInput) : null,
        programmingLanguage: data.language,
        deployTarget: data.cloud,
        dbPlatform: data.dbPlatform,
        projectScope: data.projectScope,
        autopilot: data.autopilot,
        vcsRepoUrl: data.vcsRepoUrl || null,
        budgetUsd: effectiveBudget,
        createdByUserId: auth.user.id,
        tenantId: effectiveTenantId,
        agentRun: {
          create: {
            status: "PLANNING",
            logsJson: JSON.stringify([
              {
                timestamp: new Date().toISOString(),
                agent: "System",
                message: `Initialized durable Vercel Workflow for '${data.projectName}' (${data.language} / ${data.cloud} / ${data.dbPlatform}).`,
                type: "info",
              },
            ]),
          },
        },
      },
    });

    // Trigger durable Vercel Workflow
    const wfRun = await start(generateEnterpriseAppWorkflow, [projectId]);
    await prisma.agentRun.update({
      where: { projectId },
      data: { workflowRunId: wfRun.runId },
    });

    await recordAuditLog({
      actorId: auth.user.id,
      actorEmail: auth.user.email,
      action: "CREATE_PROJECT",
      resourceType: "project",
      resourceId: projectId,
      metadata: {
        inputMode: data.inputMode,
        workspaceTopology: data.workspaceTopology,
        language: data.language,
        autopilot: data.autopilot,
      },
      request,
    });

    return NextResponse.json({ projectId, workflowRunId: wfRun.runId, status: "PLANNING" }, { status: 201 });
  } catch (err) {
    console.error("[CreateProject] Error:", err);
    return NextResponse.json(
      { error: "Failed to create project run." },
      { status: 500 }
    );
  }
}
