import { NextResponse } from "next/server";
import { z } from "zod";
import { start } from "workflow/api";
import { prisma } from "@/lib/db";
import { ensureBootstrapData, requireAuthOrApiToken } from "@/lib/auth";
import { loadSettings } from "@/lib/settings";
import { generateEnterpriseAppWorkflow } from "@/workflows/generate-app";
import { enforceRateLimit } from "@/lib/rate-limit";
import { recordAuditLog } from "@/lib/audit";

const modelSpecSchema = z.object({
  provider: z.enum(["anthropic", "google", "openai"]),
  model: z.string().trim().min(1).max(120),
});

const createBenchmarkSchema = z.object({
  name: z.string().trim().min(2).max(120),
  prompt: z.string().trim().min(10).max(20_000),
  language: z.enum(["typescript", "go", "python", "java", "csharp", "cpp"]).default("typescript"),
  cloud: z.enum(["vercel", "aws", "gcp", "azure", "onprem"]).default("aws"),
  dbPlatform: z.enum(["postgresql", "mysql", "mongodb", "redis", "none"]).default("postgresql"),
  projectScope: z.enum(["small", "medium", "large"]).default("small"),
  modelA: modelSpecSchema,
  modelB: modelSpecSchema,
  budgetUsd: z.number().min(0.5).max(100).default(3.0),
});

export async function GET(request: Request) {
  const auth = await requireAuthOrApiToken(request);
  if ("errorResponse" in auth) return auth.errorResponse;

  await ensureBootstrapData();
  const where = auth.user.role === "admin" ? {} : { tenantId: auth.user.tenantId };
  const runs = await prisma.benchmarkRun.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: 25,
  });

  const projectIds = runs.flatMap((r) => [r.projectAId, r.projectBId]);
  const projects = await prisma.project.findMany({
    where: { id: { in: projectIds } },
    select: {
      id: true,
      agentRun: {
        select: { status: true, costJson: true, verificationJson: true },
      },
      _count: { select: { files: true } },
    },
  });
  const byId = new Map(projects.map((p) => [p.id, p]));

  const summarize = (pid: string) => {
    const p = byId.get(pid);
    if (!p) return null;
    let cost = { promptTokens: 0, completionTokens: 0, costUSD: 0 };
    let verification: {
      overallStatus?: string;
      security?: { status?: string; highCount?: number; mediumCount?: number };
      quality?: { status?: string; stubCount?: number; traceability?: { coveragePct?: number } };
      build?: { status?: string };
      tests?: { status?: string };
    } | null = null;
    try {
      if (p.agentRun?.costJson) cost = JSON.parse(p.agentRun.costJson);
    } catch {
      // ignore malformed cost JSON
    }
    try {
      if (p.agentRun?.verificationJson) verification = JSON.parse(p.agentRun.verificationJson);
    } catch {
      // ignore malformed verification JSON
    }

    return {
      projectId: p.id,
      status: p.agentRun?.status || "PLANNING",
      fileCount: p._count.files,
      totalTokens: cost.promptTokens + cost.completionTokens,
      costUSD: cost.costUSD,
      securityStatus: verification?.security?.status || "pending",
      highFindings: verification?.security?.highCount ?? 0,
      qualityStatus: verification?.quality?.status || "pending",
      prdCoveragePct: verification?.quality?.traceability?.coveragePct ?? 0,
      buildStatus: verification?.build?.status || "pending",
      testStatus: verification?.tests?.status || "pending",
    };
  };

  return NextResponse.json(
    runs.map((r) => ({
      id: r.id,
      name: r.name,
      language: r.language,
      prompt: r.prompt,
      modelALabel: r.modelALabel,
      modelBLabel: r.modelBLabel,
      createdAt: r.createdAt,
      resultA: summarize(r.projectAId),
      resultB: summarize(r.projectBId),
    }))
  );
}

export async function POST(request: Request) {
  const auth = await requireAuthOrApiToken(request, ["admin", "developer", "user"]);
  if ("errorResponse" in auth) return auth.errorResponse;

  const limited = await enforceRateLimit(request, "create-benchmark", 5, 60, auth.user.id);
  if (limited) return limited;

  await ensureBootstrapData();
  const raw = await request.json().catch(() => null);
  const parsed = createBenchmarkSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid benchmark payload." },
      { status: 400 }
    );
  }

  const d = parsed.data;
  const settings = await loadSettings();
  const hasKey = (p: string) =>
    (p === "anthropic" && Boolean(settings.anthropicApiKey)) ||
    (p === "google" && Boolean(settings.googleApiKey)) ||
    (p === "openai" && Boolean(settings.openaiApiKey));

  if (!hasKey(d.modelA.provider) || !hasKey(d.modelB.provider)) {
    return NextResponse.json(
      {
        error: `Both providers (${d.modelA.provider} and ${d.modelB.provider}) must have API keys configured in /admin.`,
      },
      { status: 400 }
    );
  }

  // Enforce tenant monthly USD budget before spawning two parallel Autopilot workflows
  const tenant = await prisma.tenant.findUnique({
    where: { id: auth.user.tenantId },
    select: { monthlyBudgetUsd: true },
  });
  if (tenant?.monthlyBudgetUsd && tenant.monthlyBudgetUsd > 0) {
    const monthStart = new Date();
    monthStart.setDate(1);
    monthStart.setHours(0, 0, 0, 0);
    const tenantRuns = await prisma.agentRun.findMany({
      where: { project: { tenantId: auth.user.tenantId }, updatedAt: { gte: monthStart } },
      select: { costJson: true },
      take: 500,
    });
    let monthlySpend = 0;
    for (const r of tenantRuns) {
      try {
        monthlySpend += Number(JSON.parse(r.costJson).costUSD) || 0;
      } catch {
        // ignore malformed cost JSON
      }
    }
    if (monthlySpend >= tenant.monthlyBudgetUsd) {
      return NextResponse.json(
        { error: `Tenant monthly budget cap ($${tenant.monthlyBudgetUsd.toFixed(2)}) reached.` },
        { status: 402 }
      );
    }
  }

  const ts = Date.now();
  const projectAId = `benchA_${ts}_${Math.random().toString(36).slice(2, 6)}`;
  const projectBId = `benchB_${ts}_${Math.random().toString(36).slice(2, 6)}`;
  const labelA = `${d.modelA.provider}/${d.modelA.model}`;
  const labelB = `${d.modelB.provider}/${d.modelB.model}`;

  await prisma.$transaction([
    prisma.project.create({
      data: {
        id: projectAId,
        name: `${d.name} [A: ${d.modelA.model}]`,
        inputMode: "prompt",
        description: d.prompt,
        programmingLanguage: d.language,
        deployTarget: d.cloud,
        dbPlatform: d.dbPlatform,
        projectScope: d.projectScope,
        autopilot: true,
        budgetUsd: d.budgetUsd,
        createdByUserId: auth.user.id,
        modelOverrideJson: JSON.stringify(d.modelA),
        tenantId: auth.user.tenantId,
        agentRun: { create: { status: "PLANNING" } },
      },
    }),
    prisma.project.create({
      data: {
        id: projectBId,
        name: `${d.name} [B: ${d.modelB.model}]`,
        inputMode: "prompt",
        description: d.prompt,
        programmingLanguage: d.language,
        deployTarget: d.cloud,
        dbPlatform: d.dbPlatform,
        projectScope: d.projectScope,
        autopilot: true,
        budgetUsd: d.budgetUsd,
        createdByUserId: auth.user.id,
        modelOverrideJson: JSON.stringify(d.modelB),
        tenantId: auth.user.tenantId,
        agentRun: { create: { status: "PLANNING" } },
      },
    }),
  ]);

  const benchmark = await prisma.benchmarkRun.create({
    data: {
      name: d.name,
      language: d.language,
      prompt: d.prompt,
      projectAId,
      projectBId,
      modelALabel: labelA,
      modelBLabel: labelB,
      tenantId: auth.user.tenantId,
    },
  });

  const [wfA, wfB] = await Promise.all([
    start(generateEnterpriseAppWorkflow, [projectAId]),
    start(generateEnterpriseAppWorkflow, [projectBId]),
  ]);

  await Promise.all([
    prisma.agentRun.update({ where: { projectId: projectAId }, data: { workflowRunId: wfA.runId } }),
    prisma.agentRun.update({ where: { projectId: projectBId }, data: { workflowRunId: wfB.runId } }),
  ]);

  await recordAuditLog({
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: "START_BENCHMARK",
    resourceType: "benchmark",
    resourceId: benchmark.id,
    metadata: { labelA, labelB, language: d.language },
    request,
  });

  return NextResponse.json({ id: benchmark.id, projectAId, projectBId }, { status: 201 });
}
