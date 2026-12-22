import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requireAuthOrApiToken } from "@/lib/auth";
import { isValidFilePath, isValidProjectId, normalizeVirtualPath } from "@/lib/codegen/path-safety";
import {
  buildTopologicalWaves,
  getDefaultVerificationCommands,
  type ContractFileSpec,
  type FileRole,
} from "@/lib/codegen/contracts";
import { upsertProjectFile } from "@/lib/codegen/workspace-store";
import { recordAuditLog } from "@/lib/audit";

const fileSpecSchema = z.object({
  path: z.string().min(1).max(240),
  description: z.string().min(1).max(500),
  role: z.enum(["docs", "config", "types", "schema", "service", "handler", "ui", "test", "infra"]),
  dependsOn: z.array(z.string()).default([]),
  exports: z.array(z.string()).default([]),
  satisfies: z.array(z.string()).optional(),
});

const putContractSchema = z.object({
  moduleName: z.string().trim().min(1).max(120),
  sharedContracts: z.string().max(10_000).default(""),
  files: z.array(fileSpecSchema).min(1).max(30),
});

export async function PUT(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuthOrApiToken(request, ["admin", "developer", "user"]);
  if ("errorResponse" in auth) return auth.errorResponse;

  const { id } = await context.params;
  if (!isValidProjectId(id)) {
    return NextResponse.json({ error: "Invalid project ID." }, { status: 400 });
  }

  const project = await prisma.project.findUnique({
    where: { id },
    include: { agentRun: { select: { status: true } } },
  });
  if (!project || (auth.user.role !== "admin" && project.tenantId !== auth.user.tenantId)) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  const busyStatuses = new Set(["PLANNING", "GENERATING", "REVIEWING", "AUDITING", "VERIFYING", "DOCUMENTING"]);
  if (project.agentRun && busyStatuses.has(project.agentRun.status)) {
    return NextResponse.json(
      { error: `Cannot edit DAG contract while workflow is in '${project.agentRun.status}'.` },
      { status: 409 }
    );
  }

  const raw = await request.json().catch(() => null);
  const parsed = putContractSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid contract specification." },
      { status: 400 }
    );
  }

  const normalizedFiles: ContractFileSpec[] = [];
  const seen = new Set<string>();
  for (const f of parsed.data.files) {
    const clean = normalizeVirtualPath(f.path);
    if (!isValidFilePath(clean) || seen.has(clean)) {
      return NextResponse.json({ error: `Invalid or duplicate file path '${f.path}'.` }, { status: 400 });
    }
    seen.add(clean);
    normalizedFiles.push({
      path: clean,
      description: f.description.trim(),
      role: f.role as FileRole,
      dependsOn: f.dependsOn.map((d) => normalizeVirtualPath(d)).filter((d) => d !== clean),
      exports: f.exports,
      ...(f.satisfies && f.satisfies.length > 0 ? { satisfies: f.satisfies } : {}),
    });
  }

  // Keep only dependencies referencing existing files in the contract
  for (const f of normalizedFiles) {
    f.dependsOn = f.dependsOn.filter((d) => seen.has(d));
  }

  const waves = buildTopologicalWaves(normalizedFiles);
  const fullContract = {
    moduleName: parsed.data.moduleName,
    language: project.programmingLanguage,
    dependencies: [],
    verificationCommands: getDefaultVerificationCommands(project.programmingLanguage),
    sharedContracts: parsed.data.sharedContracts,
    files: normalizedFiles,
  };

  await upsertProjectFile({
    projectId: id,
    filePath: "docs/contract.json",
    content: JSON.stringify(fullContract, null, 2) + "\n",
    agent: `User (${auth.user.username})`,
    reason: "Interactive Visual DAG Contract update",
    role: "docs",
  });

  const contractSummary = {
    moduleName: fullContract.moduleName,
    sharedContracts: fullContract.sharedContracts,
    waves: waves.map((w) =>
      w.map((f) => ({
        path: f.path,
        description: f.description,
        role: f.role,
        dependsOn: f.dependsOn,
        exports: f.exports,
        satisfies: f.satisfies || [],
      }))
    ),
  };

  await prisma.agentRun.update({
    where: { projectId: id },
    data: { contractJson: JSON.stringify(contractSummary) },
  });

  await recordAuditLog({
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: "EDIT_DAG_CONTRACT",
    resourceType: "project",
    resourceId: id,
    metadata: { fileCount: normalizedFiles.length, waveCount: waves.length },
    request,
  });

  return NextResponse.json({ success: true, contract: contractSummary });
}
