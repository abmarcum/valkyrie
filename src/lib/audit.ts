import { prisma } from "./db";
import { getClientIp } from "./rate-limit";

export async function recordAuditLog(params: {
  actorId: string;
  actorEmail: string;
  action: string;
  resourceType: string;
  resourceId: string;
  metadata?: Record<string, unknown>;
  request?: Request;
}): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: {
        actorId: params.actorId,
        actorEmail: params.actorEmail,
        action: params.action,
        resourceType: params.resourceType,
        resourceId: params.resourceId,
        metadataJson: JSON.stringify(params.metadata || {}),
        ipAddress: params.request ? getClientIp(params.request) : "system",
      },
    });
  } catch (err) {
    console.warn("[AuditLog] Non-fatal write error:", err instanceof Error ? err.message : String(err));
  }
}
