import { prisma } from "../db";
import { computeUnifiedDiff } from "./diff";
import { inferFileRole, type FileRole } from "./contracts";
import { isValidFilePath, normalizeVirtualPath } from "./path-safety";
import { checkBudgetGuard, type BudgetCheckResult } from "./security-scan";
import { calculateLlmCost } from "../settings";

const MAX_FILE_BYTES = 512 * 1024; // 512 KB

export interface RunLogEntry {
  timestamp: string;
  agent: string;
  message: string;
  type: "info" | "success" | "warning" | "error";
}

export interface RunCostInfo {
  promptTokens: number;
  completionTokens: number;
  costUSD: number;
}

export async function listProjectFiles(projectId: string) {
  return prisma.projectFile.findMany({
    where: { projectId },
    select: { path: true, role: true, sizeBytes: true, updatedBy: true, updatedAt: true },
    orderBy: { path: "asc" },
  });
}

export async function loadAllProjectFiles(
  projectId: string
): Promise<Array<{ path: string; content: string; role: string }>> {
  return prisma.projectFile.findMany({
    where: { projectId },
    select: { path: true, content: true, role: true },
    orderBy: { path: "asc" },
  });
}

export async function loadProjectFilesByPaths(
  projectId: string,
  paths: string[]
): Promise<Array<{ path: string; content: string; role: string }>> {
  const cleanPaths = paths
    .map((p) => normalizeVirtualPath(p))
    .filter((p) => isValidFilePath(p));
  if (cleanPaths.length === 0) return [];
  return prisma.projectFile.findMany({
    where: { projectId, path: { in: cleanPaths } },
    select: { path: true, content: true, role: true },
    orderBy: { path: "asc" },
  });
}

export async function getProjectFile(projectId: string, rawPath: string) {
  const clean = normalizeVirtualPath(rawPath);
  if (!isValidFilePath(clean)) return null;
  return prisma.projectFile.findUnique({
    where: { projectId_path: { projectId, path: clean } },
  });
}

export async function upsertProjectFile(params: {
  projectId: string;
  filePath: string;
  content: string;
  agent: string;
  reason?: string;
  role?: FileRole;
}): Promise<{ path: string; sizeBytes: number; diffRecorded: boolean }> {
  const clean = normalizeVirtualPath(params.filePath);
  if (!isValidFilePath(clean)) {
    throw new Error(`Invalid file path '${params.filePath}'.`);
  }
  const sizeBytes = Buffer.byteLength(params.content, "utf-8");
  if (sizeBytes > MAX_FILE_BYTES) {
    throw new Error(`File '${clean}' exceeds maximum allowed size of ${MAX_FILE_BYTES} bytes.`);
  }

  const existing = await prisma.projectFile.findUnique({
    where: { projectId_path: { projectId: params.projectId, path: clean } },
    select: { content: true, role: true },
  });

  const role = params.role || (existing?.role as FileRole) || inferFileRole(clean);

  await prisma.projectFile.upsert({
    where: { projectId_path: { projectId: params.projectId, path: clean } },
    update: {
      content: params.content,
      role,
      sizeBytes,
      updatedBy: params.agent,
    },
    create: {
      projectId: params.projectId,
      path: clean,
      content: params.content,
      role,
      sizeBytes,
      updatedBy: params.agent,
    },
  });

  const previous = existing?.content ?? "";
  let diffRecorded = false;
  if (previous !== params.content) {
    const diff = computeUnifiedDiff(previous, params.content, clean);
    await prisma.fileDiff.create({
      data: {
        projectId: params.projectId,
        filePath: clean,
        agent: params.agent,
        reason: params.reason || (existing ? "File updated" : "File created"),
        additions: diff.additions,
        deletions: diff.deletions,
        unifiedDiff: diff.unifiedDiff,
      },
    });
    diffRecorded = true;
  }

  return { path: clean, sizeBytes, diffRecorded };
}

export async function applySurgicalEditInDb(params: {
  projectId: string;
  filePath: string;
  oldText: string;
  newText: string;
  agent: string;
  reason?: string;
}): Promise<{ ok: boolean; content: string; modifiedFile?: string }> {
  const clean = normalizeVirtualPath(params.filePath);
  if (!isValidFilePath(clean)) {
    return { ok: false, content: `Error: Invalid file path '${params.filePath}'.` };
  }
  if (!params.oldText) {
    return { ok: false, content: "Error: oldText must be a non-empty string." };
  }

  const existing = await prisma.projectFile.findUnique({
    where: { projectId_path: { projectId: params.projectId, path: clean } },
  });
  if (!existing) {
    return { ok: false, content: `Error: File '${clean}' does not exist.` };
  }

  const firstIdx = existing.content.indexOf(params.oldText);
  if (firstIdx === -1) {
    return {
      ok: false,
      content: `Error: oldText not found in '${clean}'. Use read_file to inspect exact lines first.`,
    };
  }
  const secondIdx = existing.content.indexOf(params.oldText, firstIdx + 1);
  if (secondIdx !== -1) {
    return {
      ok: false,
      content: `Error: oldText matched multiple locations in '${clean}'. Provide more surrounding context lines.`,
    };
  }

  const updated =
    existing.content.slice(0, firstIdx) +
    params.newText +
    existing.content.slice(firstIdx + params.oldText.length);

  if (Buffer.byteLength(updated, "utf-8") > MAX_FILE_BYTES) {
    return { ok: false, content: `Error: Updated file exceeds ${MAX_FILE_BYTES} bytes.` };
  }

  await upsertProjectFile({
    projectId: params.projectId,
    filePath: clean,
    content: updated,
    agent: params.agent,
    reason: params.reason || "Surgical edit",
  });

  return {
    ok: true,
    content: `Successfully updated '${clean}' (${existing.content.length} -> ${updated.length} chars).`,
    modifiedFile: clean,
  };
}

export async function bulkInsertProjectFiles(params: {
  projectId: string;
  files: Array<{ path: string; content: string; role?: FileRole }>;
  agent: string;
}): Promise<number> {
  const rows: Array<{
    projectId: string;
    path: string;
    content: string;
    role: string;
    sizeBytes: number;
    updatedBy: string;
  }> = [];

  for (const f of params.files) {
    const clean = normalizeVirtualPath(f.path);
    if (!isValidFilePath(clean)) continue;
    const sizeBytes = Buffer.byteLength(f.content, "utf-8");
    if (sizeBytes > MAX_FILE_BYTES) continue;
    rows.push({
      projectId: params.projectId,
      path: clean,
      content: f.content,
      role: f.role || inferFileRole(clean),
      sizeBytes,
      updatedBy: params.agent,
    });
  }

  if (rows.length === 0) return 0;
  const result = await prisma.projectFile.createMany({
    data: rows,
    skipDuplicates: true,
  });
  return result.count;
}

export async function appendRunLogs(
  projectId: string,
  entries: Array<{ agent: string; message: string; type?: RunLogEntry["type"] }>,
  status?: string
): Promise<void> {
  if (entries.length === 0 && !status) return;
  await prisma.$transaction(async (tx) => {
    const run = await tx.agentRun.findUnique({
      where: { projectId },
      select: { logsJson: true },
    });
    let logs: RunLogEntry[] = [];
    if (run?.logsJson) {
      try {
        const parsed = JSON.parse(run.logsJson);
        if (Array.isArray(parsed)) logs = parsed;
      } catch {
        logs = [];
      }
    }
    const nowIso = new Date().toISOString();
    for (const e of entries) {
      logs.push({
        timestamp: nowIso,
        agent: e.agent,
        message: e.message,
        type: e.type || "info",
      });
    }
    if (logs.length > 400) {
      logs = logs.slice(-400);
    }

    await tx.agentRun.update({
      where: { projectId },
      data: {
        logsJson: JSON.stringify(logs),
        ...(status ? { status } : {}),
      },
    });
  });
}

export async function appendRunLog(
  projectId: string,
  agent: string,
  message: string,
  type: RunLogEntry["type"] = "info",
  status?: string
): Promise<void> {
  await appendRunLogs(projectId, [{ agent, message, type }], status);
}

export async function recordBatchTokenUsage(
  projectId: string,
  usages: Array<{
    provider: string;
    model?: string;
    promptTokens: number;
    completionTokens: number;
    cacheReadTokens?: number;
  }>
): Promise<RunCostInfo> {
  const validUsages = usages.filter(
    (u) => u.promptTokens > 0 || u.completionTokens > 0 || (u.cacheReadTokens || 0) > 0
  );
  return prisma.$transaction(async (tx) => {
    const run = await tx.agentRun.findUnique({
      where: { projectId },
      select: { costJson: true },
    });
    let current: RunCostInfo = { promptTokens: 0, completionTokens: 0, costUSD: 0 };
    if (run?.costJson) {
      try {
        const parsed = JSON.parse(run.costJson);
        current = {
          promptTokens: Number(parsed.promptTokens) || 0,
          completionTokens: Number(parsed.completionTokens) || 0,
          costUSD: Number(parsed.costUSD) || 0,
        };
      } catch {
        // keep zero
      }
    }

    if (validUsages.length === 0) return current;

    let addPrompt = 0;
    let addCompletion = 0;
    let addCost = 0;
    for (const u of validUsages) {
      addPrompt += u.promptTokens;
      addCompletion += u.completionTokens;
      addCost += calculateLlmCost(
        u.provider,
        u.promptTokens,
        u.completionTokens,
        u.model,
        u.cacheReadTokens || 0
      ).totalCost;
    }

    const next: RunCostInfo = {
      promptTokens: current.promptTokens + addPrompt,
      completionTokens: current.completionTokens + addCompletion,
      costUSD: Number((current.costUSD + addCost).toFixed(6)),
    };

    await tx.agentRun.update({
      where: { projectId },
      data: { costJson: JSON.stringify(next) },
    });

    return next;
  });
}

export async function recordTokenUsage(
  projectId: string,
  provider: string,
  promptTokens: number,
  completionTokens: number,
  model?: string,
  cacheReadTokens?: number
): Promise<RunCostInfo> {
  return recordBatchTokenUsage(projectId, [
    { provider, model, promptTokens, completionTokens, cacheReadTokens },
  ]);
}

export async function checkProjectBudget(projectId: string): Promise<BudgetCheckResult> {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    include: { tenant: true, agentRun: true },
  });
  if (!project) return { allowed: false, reason: "Project not found." };

  let currentRunCostUsd = 0;
  if (project.agentRun?.costJson) {
    try {
      currentRunCostUsd = Number(JSON.parse(project.agentRun.costJson).costUSD) || 0;
    } catch {
      currentRunCostUsd = 0;
    }
  }

  // Sum tenant monthly spend
  const monthStart = new Date();
  monthStart.setDate(1);
  monthStart.setHours(0, 0, 0, 0);

  const tenantRuns = await prisma.agentRun.findMany({
    where: {
      project: { tenantId: project.tenantId },
      updatedAt: { gte: monthStart },
    },
    select: { costJson: true },
  });

  let tenantMonthlySpendUsd = 0;
  for (const r of tenantRuns) {
    try {
      tenantMonthlySpendUsd += Number(JSON.parse(r.costJson).costUSD) || 0;
    } catch {
      // ignore malformed
    }
  }

  return checkBudgetGuard({
    currentRunCostUsd,
    runBudgetUsd: project.budgetUsd,
    tenantMonthlySpendUsd,
    tenantMonthlyBudgetUsd: project.tenant.monthlyBudgetUsd,
  });
}

export async function isRunCancelled(projectId: string): Promise<boolean> {
  const run = await prisma.agentRun.findUnique({
    where: { projectId },
    select: { status: true },
  });
  return run?.status === "CANCELLED";
}
