import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuthOrApiToken } from "@/lib/auth";
import { isValidProjectId } from "@/lib/codegen/path-safety";
import { loadAllProjectFiles } from "@/lib/codegen/workspace-store";
import { createZipBuffer } from "@/lib/codegen/zip";
import { recordAuditLog } from "@/lib/audit";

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

  const project = await prisma.project.findUnique({ where: { id }, select: { name: true, tenantId: true } });
  if (!project || (auth.user.role !== "admin" && project.tenantId !== auth.user.tenantId)) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  const files = await loadAllProjectFiles(id);
  if (files.length === 0) {
    return NextResponse.json({ error: "No files generated yet for this project." }, { status: 404 });
  }

  const zipBuffer = createZipBuffer(
    files.map((f) => ({ name: f.path, content: f.content }))
  );

  await recordAuditLog({
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: "EXPORT_ZIP",
    resourceType: "project",
    resourceId: id,
    metadata: { fileCount: files.length, zipBytes: zipBuffer.length },
    request,
  });

  const safeSlug =
    project.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || id;

  return new NextResponse(new Uint8Array(zipBuffer), {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${safeSlug}.zip"`,
      "Content-Length": String(zipBuffer.length),
      "Cache-Control": "no-store",
    },
  });
}
