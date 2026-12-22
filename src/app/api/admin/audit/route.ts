import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/auth";

export async function GET(request: Request) {
  const auth = requireAuth(request, ["admin"]);
  if ("errorResponse" in auth) return auth.errorResponse;

  const logs = await prisma.auditLog.findMany({
    orderBy: { createdAt: "desc" },
    take: 100,
  });

  return NextResponse.json(
    logs.map((l) => {
      let metadata: Record<string, unknown> = {};
      try {
        metadata = JSON.parse(l.metadataJson || "{}");
      } catch {
        metadata = {};
      }
      return {
        id: l.id,
        actorEmail: l.actorEmail,
        action: l.action,
        resourceType: l.resourceType,
        resourceId: l.resourceId,
        ipAddress: l.ipAddress,
        metadata,
        createdAt: l.createdAt,
      };
    })
  );
}
