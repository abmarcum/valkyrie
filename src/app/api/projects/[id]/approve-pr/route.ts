import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuthOrApiToken } from "@/lib/auth";
import { isValidProjectId } from "@/lib/codegen/path-safety";
import { appendRunLog } from "@/lib/codegen/workspace-store";
import { recordAuditLog } from "@/lib/audit";

/**
 * Two-person peer approval endpoint for regulated enterprise PR releases (HIPAA, PCI-DSS, FedRAMP).
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireAuthOrApiToken(request, ["admin", "developer"]);
  if ("errorResponse" in auth) return auth.errorResponse;

  const { id } = await context.params;
  if (!isValidProjectId(id)) {
    return NextResponse.json({ error: "Invalid project ID." }, { status: 400 });
  }

  const project = await prisma.project.findUnique({ where: { id } });
  if (!project || (auth.user.role !== "admin" && project.tenantId !== auth.user.tenantId)) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  if (project.createdByUserId && project.createdByUserId === auth.user.id && auth.user.role !== "admin") {
    return NextResponse.json(
      { error: "Two-person governance requires a second reviewer (or an admin) to approve regulated PR releases." },
      { status: 403 }
    );
  }

  await prisma.project.update({
    where: { id },
    data: {
      prApprovedBy: auth.user.email,
      prApprovedAt: new Date(),
    },
  });

  await appendRunLog(
    id,
    "Governance Gate",
    `PR release peer-approved by ${auth.user.email} (${auth.user.role}).`,
    "success"
  );

  await recordAuditLog({
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: "APPROVE_PR_RELEASE",
    resourceType: "project",
    resourceId: id,
    request,
  });

  return NextResponse.json({ success: true, prApprovedBy: auth.user.email });
}
