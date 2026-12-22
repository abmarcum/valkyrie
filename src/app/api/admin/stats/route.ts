import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { ensureBootstrapData, requireAuth } from "@/lib/auth";
import { loadSettings } from "@/lib/settings";

export async function GET(request: Request) {
  const auth = requireAuth(request, ["admin"]);
  if ("errorResponse" in auth) return auth.errorResponse;

  await ensureBootstrapData();
  const [projectCount, runs, settings] = await Promise.all([
    prisma.project.count(),
    prisma.agentRun.findMany({ select: { costJson: true, status: true } }),
    loadSettings(),
  ]);

  let totalCostUSD = 0;
  let totalTokens = 0;
  const statusCounts: Record<string, number> = {};

  for (const r of runs) {
    statusCounts[r.status] = (statusCounts[r.status] || 0) + 1;
    try {
      const c = JSON.parse(r.costJson || "{}");
      totalCostUSD += Number(c.costUSD) || 0;
      totalTokens += (Number(c.promptTokens) || 0) + (Number(c.completionTokens) || 0);
    } catch {
      // ignore malformed
    }
  }

  return NextResponse.json({
    projectCount,
    runsCount: runs.length,
    totalCostUSD: Number(totalCostUSD.toFixed(4)),
    totalTokens,
    statusCounts,
    activeProvider: settings.selectedProvider,
    activeModel: settings.selectedModel,
    sandboxEnabled: settings.sandboxEnabled,
  });
}
