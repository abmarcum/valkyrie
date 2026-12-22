import { NextResponse } from "next/server";
import { getSessionFromRequest, isQuickLoginEnabled } from "@/lib/auth";

export async function GET(request: Request) {
  const user = getSessionFromRequest(request);
  return NextResponse.json({
    authenticated: Boolean(user),
    user,
    quickLoginEnabled: isQuickLoginEnabled(),
  });
}
