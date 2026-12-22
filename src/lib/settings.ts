import { prisma } from "./db";
import { decryptSecret, encryptSecret, isEncryptedSecret, isMaskedApiKey, maskApiKey } from "./crypto";
import { normalizeModelId } from "./codegen/llm";

export interface ResolvedSettings {
  selectedProvider: "anthropic" | "google" | "openai";
  selectedModel: string;
  reasoningModel: string;
  fastModel: string;
  anthropicApiKey: string;
  googleApiKey: string;
  openaiApiKey: string;
  githubToken: string;
  githubWebhookSecret: string;
  vercelDeployToken: string;
  vercelTeamId: string;
  fallbackProviders: string[];
  defaultRunBudgetUsd: number;
  sandboxEnabled: boolean;
  sandboxImage: string;
  orgPlaybook: string;
  requireTwoPersonPr: boolean;
  keysEncrypted: boolean;
}

const VALID_PROVIDERS = new Set(["anthropic", "google", "openai"]);
const SETTINGS_CACHE_TTL_MS = 5_000;
let settingsCache: { expiresAt: number; value: ResolvedSettings } | null = null;

export function invalidateSettingsCache(): void {
  settingsCache = null;
}

export function normalizeProvider(provider: string | undefined): "anthropic" | "google" | "openai" {
  const p = (provider || "anthropic").toLowerCase().trim();
  if (VALID_PROVIDERS.has(p)) {
    return p as "anthropic" | "google" | "openai";
  }
  return "anthropic";
}

function safeDecrypt(val: string | null | undefined): string {
  if (!val) return "";
  try {
    return decryptSecret(val);
  } catch {
    return "";
  }
}

export async function loadSettings(bypassCache: boolean = false): Promise<ResolvedSettings> {
  if (!bypassCache && settingsCache && settingsCache.expiresAt > Date.now()) {
    return { ...settingsCache.value, fallbackProviders: [...settingsCache.value.fallbackProviders] };
  }

  const row = await prisma.systemSetting.findUnique({ where: { id: "global" } }).catch(() => null);

  let fallbackProviders = ["google", "openai", "anthropic"];
  if (row?.fallbackProviders) {
    try {
      const parsed = JSON.parse(row.fallbackProviders);
      if (Array.isArray(parsed)) {
        fallbackProviders = parsed.filter((p): p is string => typeof p === "string");
      }
    } catch {
      // Keep default failover chain
    }
  }

  const storedEncryptedValues = [
    row?.anthropicApiKeyEnc,
    row?.googleApiKeyEnc,
    row?.openaiApiKeyEnc,
    row?.githubTokenEnc,
    row?.githubWebhookSecEnc,
    row?.vercelDeployTokenEnc,
  ].filter((v): v is string => typeof v === "string" && v.length > 0);

  const keysEncrypted =
    storedEncryptedValues.length === 0 ||
    storedEncryptedValues.every((v) => isEncryptedSecret(v));

  const resolvedProvider = normalizeProvider(row?.selectedProvider);
  const resolved: ResolvedSettings = {
    selectedProvider: resolvedProvider,
    selectedModel: normalizeModelId(resolvedProvider, row?.selectedModel),
    reasoningModel: row?.reasoningModel?.trim()
      ? normalizeModelId(resolvedProvider, row.reasoningModel)
      : "",
    fastModel: row?.fastModel?.trim()
      ? normalizeModelId(resolvedProvider, row.fastModel)
      : "",
    anthropicApiKey: safeDecrypt(row?.anthropicApiKeyEnc) || process.env.ANTHROPIC_API_KEY || "",
    googleApiKey: safeDecrypt(row?.googleApiKeyEnc) || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "",
    openaiApiKey: safeDecrypt(row?.openaiApiKeyEnc) || process.env.OPENAI_API_KEY || "",
    githubToken: safeDecrypt(row?.githubTokenEnc) || process.env.GITHUB_TOKEN || "",
    githubWebhookSecret: safeDecrypt(row?.githubWebhookSecEnc) || process.env.GITHUB_WEBHOOK_SECRET || "",
    vercelDeployToken: safeDecrypt(row?.vercelDeployTokenEnc) || process.env.VERCEL_DEPLOY_TOKEN || "",
    vercelTeamId: row?.vercelTeamId || process.env.VERCEL_TEAM_ID || "",
    fallbackProviders,
    defaultRunBudgetUsd:
      typeof row?.defaultRunBudgetUsd === "number" && row.defaultRunBudgetUsd >= 0
        ? row.defaultRunBudgetUsd
        : 5.0,
    sandboxEnabled:
      typeof row?.sandboxEnabled === "boolean"
        ? row.sandboxEnabled
        : process.env.VERCEL_SANDBOX_ENABLED === "true",
    sandboxImage: row?.sandboxImage || process.env.VERCEL_SANDBOX_IMAGE || "",
    orgPlaybook: row?.orgPlaybook || "",
    requireTwoPersonPr:
      typeof row?.requireTwoPersonPr === "boolean" ? row.requireTwoPersonPr : true,
    keysEncrypted,
  };

  settingsCache = { expiresAt: Date.now() + SETTINGS_CACHE_TTL_MS, value: resolved };
  return { ...resolved, fallbackProviders: [...resolved.fallbackProviders] };
}

export async function saveSettingsUpdate(input: {
  selectedProvider?: string;
  selectedModel?: string;
  reasoningModel?: string;
  fastModel?: string;
  anthropicApiKey?: string;
  googleApiKey?: string;
  openaiApiKey?: string;
  githubToken?: string;
  githubWebhookSecret?: string;
  vercelDeployToken?: string;
  vercelTeamId?: string;
  fallbackProviders?: string[];
  defaultRunBudgetUsd?: number;
  sandboxEnabled?: boolean;
  sandboxImage?: string;
  orgPlaybook?: string;
  requireTwoPersonPr?: boolean;
}): Promise<ResolvedSettings> {
  const current = await loadSettings(true);
  const row = await prisma.systemSetting.findUnique({ where: { id: "global" } }).catch(() => null);

  const resolveKeyEnc = (incoming: string | undefined, existingPlain: string, existingEnc: string): string => {
    if (incoming === undefined) return existingEnc;
    const trimmed = incoming.trim();
    if (!trimmed) return "";
    if (isMaskedApiKey(trimmed, existingPlain)) return existingEnc;
    return encryptSecret(trimmed);
  };

  const nextProvider = input.selectedProvider ? normalizeProvider(input.selectedProvider) : current.selectedProvider;
  const nextModel = input.selectedModel?.trim() || current.selectedModel;
  const nextReasoningModel =
    typeof input.reasoningModel === "string" ? input.reasoningModel.trim().slice(0, 120) : current.reasoningModel;
  const nextFastModel =
    typeof input.fastModel === "string" ? input.fastModel.trim().slice(0, 120) : current.fastModel;
  const nextFallbacks = Array.isArray(input.fallbackProviders)
    ? input.fallbackProviders.filter((p) => VALID_PROVIDERS.has(p))
    : current.fallbackProviders;
  const nextBudget =
    typeof input.defaultRunBudgetUsd === "number" && Number.isFinite(input.defaultRunBudgetUsd) && input.defaultRunBudgetUsd >= 0
      ? input.defaultRunBudgetUsd
      : current.defaultRunBudgetUsd;

  const cleanSandboxImage =
    typeof input.sandboxImage === "string"
      ? input.sandboxImage.trim().replace(/[^\w./:@-]/g, "")
      : current.sandboxImage;

  await prisma.systemSetting.upsert({
    where: { id: "global" },
    update: {
      selectedProvider: nextProvider,
      selectedModel: nextModel,
      reasoningModel: nextReasoningModel,
      fastModel: nextFastModel,
      anthropicApiKeyEnc: resolveKeyEnc(input.anthropicApiKey, current.anthropicApiKey, row?.anthropicApiKeyEnc || ""),
      googleApiKeyEnc: resolveKeyEnc(input.googleApiKey, current.googleApiKey, row?.googleApiKeyEnc || ""),
      openaiApiKeyEnc: resolveKeyEnc(input.openaiApiKey, current.openaiApiKey, row?.openaiApiKeyEnc || ""),
      githubTokenEnc: resolveKeyEnc(input.githubToken, current.githubToken, row?.githubTokenEnc || ""),
      githubWebhookSecEnc: resolveKeyEnc(input.githubWebhookSecret, current.githubWebhookSecret, row?.githubWebhookSecEnc || ""),
      vercelDeployTokenEnc: resolveKeyEnc(input.vercelDeployToken, current.vercelDeployToken, row?.vercelDeployTokenEnc || ""),
      vercelTeamId: typeof input.vercelTeamId === "string" ? input.vercelTeamId.trim().slice(0, 120) : current.vercelTeamId,
      fallbackProviders: JSON.stringify(nextFallbacks),
      defaultRunBudgetUsd: nextBudget,
      sandboxEnabled: typeof input.sandboxEnabled === "boolean" ? input.sandboxEnabled : current.sandboxEnabled,
      sandboxImage: cleanSandboxImage,
      orgPlaybook: typeof input.orgPlaybook === "string" ? input.orgPlaybook.slice(0, 20_000) : current.orgPlaybook,
      requireTwoPersonPr:
        typeof input.requireTwoPersonPr === "boolean"
          ? input.requireTwoPersonPr
          : current.requireTwoPersonPr,
    },
    create: {
      id: "global",
      selectedProvider: nextProvider,
      selectedModel: nextModel,
      reasoningModel: nextReasoningModel,
      fastModel: nextFastModel,
      anthropicApiKeyEnc: resolveKeyEnc(input.anthropicApiKey, current.anthropicApiKey, ""),
      googleApiKeyEnc: resolveKeyEnc(input.googleApiKey, current.googleApiKey, ""),
      openaiApiKeyEnc: resolveKeyEnc(input.openaiApiKey, current.openaiApiKey, ""),
      githubTokenEnc: resolveKeyEnc(input.githubToken, current.githubToken, ""),
      githubWebhookSecEnc: resolveKeyEnc(input.githubWebhookSecret, current.githubWebhookSecret, ""),
      vercelDeployTokenEnc: resolveKeyEnc(input.vercelDeployToken, current.vercelDeployToken, ""),
      vercelTeamId: typeof input.vercelTeamId === "string" ? input.vercelTeamId.trim().slice(0, 120) : "",
      fallbackProviders: JSON.stringify(nextFallbacks),
      defaultRunBudgetUsd: nextBudget,
      sandboxEnabled: typeof input.sandboxEnabled === "boolean" ? input.sandboxEnabled : current.sandboxEnabled,
      sandboxImage: cleanSandboxImage,
      orgPlaybook: typeof input.orgPlaybook === "string" ? input.orgPlaybook.slice(0, 20_000) : "",
      requireTwoPersonPr:
        typeof input.requireTwoPersonPr === "boolean" ? input.requireTwoPersonPr : true,
    },
  });

  invalidateSettingsCache();
  return loadSettings(true);
}

export function serializePublicSettings(settings: ResolvedSettings) {
  return {
    selectedProvider: settings.selectedProvider,
    selectedModel: settings.selectedModel,
    reasoningModel: settings.reasoningModel,
    fastModel: settings.fastModel,
    anthropicApiKey: maskApiKey(settings.anthropicApiKey),
    googleApiKey: maskApiKey(settings.googleApiKey),
    openaiApiKey: maskApiKey(settings.openaiApiKey),
    githubToken: maskApiKey(settings.githubToken),
    githubWebhookSecret: maskApiKey(settings.githubWebhookSecret),
    vercelDeployToken: maskApiKey(settings.vercelDeployToken),
    vercelTeamId: settings.vercelTeamId,
    hasAnthropicApiKey: Boolean(settings.anthropicApiKey),
    hasGoogleApiKey: Boolean(settings.googleApiKey),
    hasOpenaiApiKey: Boolean(settings.openaiApiKey),
    hasGithubToken: Boolean(settings.githubToken),
    hasGithubWebhookSecret: Boolean(settings.githubWebhookSecret),
    hasVercelDeployToken: Boolean(settings.vercelDeployToken),
    fallbackProviders: settings.fallbackProviders,
    defaultRunBudgetUsd: settings.defaultRunBudgetUsd,
    sandboxEnabled: settings.sandboxEnabled,
    sandboxImage: settings.sandboxImage,
    orgPlaybook: settings.orgPlaybook,
    requireTwoPersonPr: settings.requireTwoPersonPr,
    keysEncrypted: settings.keysEncrypted,
  };
}

export function calculateLlmCost(
  provider: string,
  promptTokens: number,
  completionTokens: number,
  model?: string,
  cacheReadTokens: number = 0
): { inputCost: number; outputCost: number; totalCost: number } {
  const p = provider.toLowerCase();
  const m = (model || "").toLowerCase();
  let inputRate = 2.0;
  let outputRate = 10.0;

  if (m.includes("haiku")) {
    inputRate = 0.1;
    outputRate = 0.5;
  } else if (m.includes("opus")) {
    inputRate = 4.0;
    outputRate = 20.0;
  } else if (m.includes("fable")) {
    inputRate = 5.0;
    outputRate = 25.0;
  } else if (m.includes("sonnet")) {
    inputRate = 2.0;
    outputRate = 10.0;
  } else if (m.includes("carbon")) {
    inputRate = 2.5;
    outputRate = 15.0;
  } else if (m.includes("flash")) {
    inputRate = 0.15;
    outputRate = 0.6;
  } else if (m.includes("helium")) {
    inputRate = 0.5;
    outputRate = 2.0;
  } else if (m.includes("neon")) {
    inputRate = 1.25;
    outputRate = 5.0;
  } else if (m.includes("astra")) {
    inputRate = 5.0;
    outputRate = 20.0;
  } else if (m.includes("luna") || m.includes("mini")) {
    inputRate = 0.15;
    outputRate = 0.6;
  } else if (m.includes("terra")) {
    inputRate = 1.0;
    outputRate = 4.0;
  } else if (p === "google") {
    inputRate = 1.25;
    outputRate = 5.0;
  } else if (p === "openai") {
    inputRate = 2.5;
    outputRate = 10.0;
  }

  // Prompt-cache reads are billed at ~10% of standard input rate.
  const cachedReadCost = (Math.max(0, cacheReadTokens) / 1_000_000) * (inputRate * 0.1);
  const inputCost = (Math.max(0, promptTokens) / 1_000_000) * inputRate + cachedReadCost;
  const outputCost = (Math.max(0, completionTokens) / 1_000_000) * outputRate;
  const totalCost = Number((inputCost + outputCost).toFixed(6));
  return { inputCost, outputCost, totalCost };
}
