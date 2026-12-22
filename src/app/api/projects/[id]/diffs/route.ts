import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuthOrApiToken } from "@/lib/auth";
import { isValidProjectId, normalizeVirtualPath } from "@/lib/codegen/path-safety";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuthOrApiToken(request);
  if ("errorResponse" in auth) return auth.errorResponse;

  const { id } = await context.params;
  if (!isValidProjectId(id)) {
    return NextResponse.json({ error: "Invalid project ID." }, { status: 400 });
  }

  const project = await prisma.project.findUnique({ where: { id }, select: { tenantId: true } });
  if (!project || (auth.user.role !== "admin" && project.tenantId !== auth.user.tenantId)) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  const pathFilter = new URL(request.url).searchParams.get("path");
  const diffs = await prisma.fileDiff.findMany({
    where: {
      projectId: id,
      ...(pathFilter ? { filePath: normalizeVirtualPath(pathFilter) } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: 100,
  });

  return NextResponse.json({
    diffs: diffs.map((d) => ({
      id: d.id,
      timestamp: d.createdAt.toISOString(),
      filePath: d.filePath,
      agent: d.agent,
      reason: d.reason,
      additions: d.additions,
      deletions: d.deletions,
      unifiedDiff: d.unifiedDiff,
    })),
  });
}
