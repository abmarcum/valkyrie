import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { requireAuth } from "@/lib/auth";
import { hashPassword } from "@/lib/crypto";

const bodySchema = z.object({
  newPassword: z.string().min(8, "Password must be at least 8 characters long.").max(128),
});

export async function POST(request: Request) {
  const auth = requireAuth(request);
  if ("errorResponse" in auth) return auth.errorResponse;

  const raw = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message || "Invalid password." }, { status: 400 });
  }

  try {
    await prisma.user.update({
      where: { id: auth.user.id },
      data: { passwordHash: hashPassword(parsed.data.newPassword) },
    });
    return NextResponse.json({ success: true, message: "Password updated successfully." });
  } catch (err) {
    console.error("[SetPassword] Error:", err);
    return NextResponse.json({ error: "Failed to update password." }, { status: 500 });
  }
}
