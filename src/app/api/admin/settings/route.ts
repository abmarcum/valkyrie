import { NextResponse } from "next/server";
import { z } from "zod";
import { ensureBootstrapData, requireAuth } from "@/lib/auth";
import { loadSettings, saveSettingsUpdate, serializePublicSettings } from "@/lib/settings";
import { recordAuditLog } from "@/lib/audit";

const updateSchema = z.object({
  selectedProvider: z.enum(["anthropic", "google", "openai"]).optional(),
  selectedModel: z.string().trim().min(1).max(120).optional(),
  reasoningModel: z.string().trim().max(120).optional(),
  fastModel: z.string().trim().max(120).optional(),
  anthropicApiKey: z.string().max(400).optional(),
  googleApiKey: z.string().max(400).optional(),
  openaiApiKey: z.string().max(400).optional(),
  githubToken: z.string().max(400).optional(),
  githubWebhookSecret: z.string().max(400).optional(),
  vercelDeployToken: z.string().max(400).optional(),
  vercelTeamId: z.string().max(120).optional(),
  fallbackProviders: z.array(z.enum(["anthropic", "google", "openai"])).optional(),
  defaultRunBudgetUsd: z.number().min(0).max(10000).optional(),
  sandboxEnabled: z.boolean().optional(),
  sandboxImage: z.string().max(300).optional(),
  orgPlaybook: z.string().max(20_000).optional(),
  requireTwoPersonPr: z.boolean().optional(),
});

export async function GET(request: Request) {
  const auth = requireAuth(request, ["admin"]);
  if ("errorResponse" in auth) return auth.errorResponse;

  await ensureBootstrapData();
  const settings = await loadSettings();
  return NextResponse.json(serializePublicSettings(settings));
}

export async function POST(request: Request) {
  const auth = requireAuth(request, ["admin"]);
  if ("errorResponse" in auth) return auth.errorResponse;

  const raw = await request.json().catch(() => null);
  const parsed = updateSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || "Invalid settings payload." },
      { status: 400 }
    );
  }

  await ensureBootstrapData();
  const updated = await saveSettingsUpdate(parsed.data);
  await recordAuditLog({
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: "UPDATE_VAULT_SETTINGS",
    resourceType: "system_setting",
    resourceId: "global",
    metadata: {
      provider: updated.selectedProvider,
      model: updated.selectedModel,
      sandboxEnabled: updated.sandboxEnabled,
      requireTwoPersonPr: updated.requireTwoPersonPr,
    },
    request,
  });
  return NextResponse.json({
    success: true,
    settings: serializePublicSettings(updated),
  });
}
