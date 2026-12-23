import crypto from "crypto";

export type ModelTier = "reasoning" | "coding" | "fast";

export interface ProviderConfig {
  provider: "anthropic" | "google" | "openai";
  model: string;
  /** Optional admin override for the reasoning tier (blank = provider default: Opus / Carbon / Astra). */
  reasoningModel?: string;
  /** Optional admin override for the fast tier (blank = provider default: Haiku / Flash / Luna). */
  fastModel?: string;
  /** When true (e.g. A/B Benchmark runs), pins all tiers to `model` without tier switching. */
  disableTierRouting?: boolean;
  anthropicApiKey?: string;
  googleApiKey?: string;
  openaiApiKey?: string;
  fallbackProviders?: string[];
}

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ToolCallRequest {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface AgentToolTurnMessage {
  role: "user" | "assistant" | "tool";
  text?: string;
  toolCalls?: ToolCallRequest[];
  /** Preserved verbatim Anthropic content blocks (including signed thinking blocks) for append-only tool turns. */
  rawAnthropicContent?: Array<Record<string, unknown>>;
  /** Preserved verbatim OpenAI Responses API output items (including reasoning & function_call items). */
  rawOpenAiOutput?: Array<Record<string, unknown>>;
  /** Preserved verbatim Gemini parts (including thought signatures) for multi-turn tool calls. */
  rawGeminiParts?: Array<Record<string, unknown>>;
  toolResults?: Array<{
    toolCallId: string;
    name: string;
    content: string;
    isError?: boolean;
  }>;
}

export interface LlmResponse {
  text: string;
  toolCalls: ToolCallRequest[];
  rawAnthropicContent?: Array<Record<string, unknown>>;
  rawOpenAiOutput?: Array<Record<string, unknown>>;
  rawGeminiParts?: Array<Record<string, unknown>>;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
  providerUsed: string;
  modelUsed: string;
  stopReason?: string;
}

export const DEFAULT_MODELS: Record<"anthropic" | "google" | "openai", string> = {
  anthropic: "claude-sonnet-5-6",
  google: "gemini-4-neon",
  openai: "gpt-6.2-sol",
};

export const REASONING_TIER_MODELS: Record<"anthropic" | "google" | "openai", string> = {
  anthropic: "claude-opus-5-6",
  google: "gemini-4-carbon",
  openai: "gpt-6.3-astra",
};

export const FAST_TIER_MODELS: Record<"anthropic" | "google" | "openai", string> = {
  anthropic: "claude-haiku-5-5",
  google: "gemini-3.8-flash",
  openai: "gpt-6-luna",
};

export const RECOMMENDED_MODELS: Record<"anthropic" | "google" | "openai", string[]> = {
  anthropic: ["claude-sonnet-5-6", "claude-opus-5-6", "claude-haiku-5-5", "claude-fable-5-2"],
  google: ["gemini-4-neon", "gemini-4-carbon", "gemini-helium", "gemini-3.8-flash"],
  openai: ["gpt-6.2-sol", "gpt-6.3-astra", "gpt-6.1-terra", "gpt-6-luna"],
};

const DEFAULT_FALLBACK_MODELS: Record<string, string> = {
  anthropic: DEFAULT_MODELS.anthropic,
  google: DEFAULT_MODELS.google,
  openai: DEFAULT_MODELS.openai,
};

/**
 * Automatically upgrades known retired/sunset model IDs stored in older DB rows
 * or presets so active workflows never fail with a 404 model_not_found error.
 */
export function normalizeModelId(provider: string, model: string | null | undefined): string {
  const p = provider.toLowerCase().trim() as "anthropic" | "google" | "openai";
  const raw = (model || "").trim();
  if (!raw) return DEFAULT_MODELS[p] || DEFAULT_MODELS.anthropic;

  if (p === "anthropic") {
    const lower = raw.toLowerCase();
    if (
      lower === "claude-sonnet-4-5-20250929" ||
      lower === "claude-sonnet-4-5" ||
      lower.startsWith("claude-sonnet-4-2025") ||
      lower === "claude-sonnet-4" ||
      lower.startsWith("claude-3-7-sonnet") ||
      lower.startsWith("claude-3-5-sonnet") ||
      lower.startsWith("claude-3-sonnet")
    ) {
      return DEFAULT_MODELS.anthropic;
    }
    if (lower.startsWith("claude-3-5-haiku") || lower.startsWith("claude-3-haiku")) {
      return FAST_TIER_MODELS.anthropic;
    }
    if (
      lower.startsWith("claude-3-opus") ||
      lower.startsWith("claude-opus-4-2025") ||
      lower === "claude-opus-4" ||
      lower.startsWith("claude-opus-4-1")
    ) {
      return "claude-opus-5-6";
    }
  }

  return raw;
}

const DEFAULT_TIMEOUT_MS = 180_000;
const RETRYABLE_HTTP_STATUSES = new Set([429, 500, 502, 503, 529]);

export function selectModelForTier(
  provider: string,
  primaryModel: string,
  tier: ModelTier = "coding",
  options?: {
    reasoningModel?: string;
    fastModel?: string;
    modelOverride?: string;
    disableTierRouting?: boolean;
  }
): string {
  const p = provider.toLowerCase().trim() as "anthropic" | "google" | "openai";
  const normalizedPrimary = normalizeModelId(p, primaryModel);

  if (options?.disableTierRouting) {
    return normalizedPrimary;
  }
  if (options?.modelOverride && options.modelOverride.trim()) {
    return normalizeModelId(p, options.modelOverride.trim());
  }
  if (process.env.ENABLE_MODEL_ROUTING === "false") {
    return normalizedPrimary;
  }

  if (tier === "reasoning") {
    const target = options?.reasoningModel?.trim() || REASONING_TIER_MODELS[p] || normalizedPrimary;
    return normalizeModelId(p, target);
  }
  if (tier === "fast") {
    const target = options?.fastModel?.trim() || FAST_TIER_MODELS[p] || normalizedPrimary;
    return normalizeModelId(p, target);
  }
  return normalizedPrimary;
}

export function resolveFailoverChain(
  config: ProviderConfig,
  tier: ModelTier = "coding",
  modelOverride?: string
): Array<{ provider: "anthropic" | "google" | "openai"; model: string }> {
  const primaryProvider = config.provider;
  const primaryModel = selectModelForTier(primaryProvider, config.model, tier, {
    reasoningModel: config.reasoningModel,
    fastModel: config.fastModel,
    modelOverride,
    disableTierRouting: config.disableTierRouting,
  });
  const chain: Array<{ provider: "anthropic" | "google" | "openai"; model: string }> = [
    { provider: primaryProvider, model: primaryModel },
  ];
  const seen = new Set<string>([primaryProvider]);

  const candidates = Array.isArray(config.fallbackProviders) ? config.fallbackProviders : [];
  for (const raw of candidates) {
    const prov = String(raw || "").toLowerCase().trim();
    if (!prov || seen.has(prov)) continue;
    if (prov !== "anthropic" && prov !== "google" && prov !== "openai") continue;

    const hasCreds =
      (prov === "anthropic" && Boolean(config.anthropicApiKey || process.env.ANTHROPIC_API_KEY)) ||
      (prov === "google" && Boolean(config.googleApiKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY)) ||
      (prov === "openai" && Boolean(config.openaiApiKey || process.env.OPENAI_API_KEY));

    if (hasCreds && DEFAULT_FALLBACK_MODELS[prov]) {
      seen.add(prov);
      chain.push({
        provider: prov,
        model: selectModelForTier(prov, DEFAULT_FALLBACK_MODELS[prov], tier),
      });
    }
  }

  return chain;
}

async function fetchWithTransientRetry(
  url: string,
  init: RequestInit,
  maxAttempts: number = 3
): Promise<Response> {
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await fetch(url, init);
      if (!RETRYABLE_HTTP_STATUSES.has(response.status) || attempt === maxAttempts) {
        return response;
      }
      const delayMs = Math.min(1500 * Math.pow(2, attempt - 1), 10_000);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    } catch (err) {
      lastError = err;
      if (attempt === maxAttempts) throw err;
      const delayMs = Math.min(1500 * Math.pow(2, attempt - 1), 10_000);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Transient fetch failure");
}

export async function callLlmText(params: {
  config: ProviderConfig;
  systemPrompt: string;
  cacheablePrefix?: string;
  userPrompt: string;
  tier?: ModelTier;
  modelOverride?: string;
  temperature?: number;
  maxTokens?: number;
}): Promise<LlmResponse> {
  return callLlmWithTools({
    config: params.config,
    systemPrompt: params.systemPrompt,
    cacheablePrefix: params.cacheablePrefix,
    messages: [{ role: "user", text: params.userPrompt }],
    tools: [],
    tier: params.tier,
    modelOverride: params.modelOverride,
    temperature: params.temperature,
    maxTokens: params.maxTokens,
  });
}

export async function callLlmWithTools(params: {
  config: ProviderConfig;
  systemPrompt: string;
  cacheablePrefix?: string;
  messages: AgentToolTurnMessage[];
  tools: ToolDefinition[];
  tier?: ModelTier;
  modelOverride?: string;
  temperature?: number;
  maxTokens?: number;
}): Promise<LlmResponse> {
  const tier = params.tier || "coding";
  const chain = resolveFailoverChain(params.config, tier, params.modelOverride);
  const errors: string[] = [];

  for (let i = 0; i < chain.length; i++) {
    const candidate = chain[i];
    try {
      return await callSingleProvider({
        ...params,
        tier,
        config: {
          ...params.config,
          provider: candidate.provider,
          model: candidate.model,
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`[${candidate.provider}/${candidate.model}] ${msg}`);
      if (i < chain.length - 1) {
        console.warn(
          `[LlmFailover] Provider '${candidate.provider}' (${candidate.model}) failed: ${msg}. Failing over to '${chain[i + 1].provider}'.`
        );
      }
    }
  }

  throw new Error(
    errors.length > 0
      ? errors.join(" | ")
      : "All configured LLM providers failed. Check your API keys in /admin."
  );
}

async function callSingleProvider(params: {
  config: ProviderConfig;
  systemPrompt: string;
  cacheablePrefix?: string;
  messages: AgentToolTurnMessage[];
  tools: ToolDefinition[];
  tier?: ModelTier;
  temperature?: number;
  maxTokens?: number;
}): Promise<LlmResponse> {
  const {
    config,
    systemPrompt,
    cacheablePrefix,
    messages,
    tools,
    tier = "coding",
    temperature = 0.2,
    maxTokens = 16384,
  } = params;

  const provider = config.provider;
  const activeModel = normalizeModelId(provider, config.model);

  if (provider === "anthropic") {
    const apiKey = config.anthropicApiKey || process.env.ANTHROPIC_API_KEY || "";
    if (!apiKey) throw new Error("Anthropic API key is not configured.");

    // Put shared cacheablePrefix FIRST so Anthropic's prefix cache hits across personas
    // (prefix caching matches from byte 0: tools -> system[0] -> system[1] -> messages).
    const systemBlocks: Array<Record<string, unknown>> = [];
    if (cacheablePrefix && cacheablePrefix.trim().length > 0) {
      systemBlocks.push({
        type: "text",
        text: cacheablePrefix,
        cache_control: { type: "ephemeral" },
      });
    }
    systemBlocks.push({ type: "text", text: systemPrompt });

    const anthropicMessages: Array<Record<string, unknown>> = [];
    for (let mi = 0; mi < messages.length; mi++) {
      const msg = messages[mi];
      if (msg.role === "user") {
        anthropicMessages.push({ role: "user", content: msg.text || "" });
      } else if (msg.role === "assistant") {
        if (msg.rawAnthropicContent && msg.rawAnthropicContent.length > 0) {
          // Echo assistant blocks verbatim to preserve signed adaptive thinking blocks.
          anthropicMessages.push({
            role: "assistant",
            content: msg.rawAnthropicContent,
          });
        } else {
          const blocks: Array<Record<string, unknown>> = [];
          if (msg.text && msg.text.trim()) blocks.push({ type: "text", text: msg.text });
          for (const tc of msg.toolCalls || []) {
            blocks.push({ type: "tool_use", id: tc.id, name: tc.name, input: tc.input });
          }
          anthropicMessages.push({
            role: "assistant",
            content: blocks.length > 0 ? blocks : [{ type: "text", text: "" }],
          });
        }
      } else if (msg.role === "tool" && msg.toolResults && msg.toolResults.length > 0) {
        const isLastToolTurn = mi === messages.length - 1;
        anthropicMessages.push({
          role: "user",
          content: msg.toolResults.map((tr, tri) => {
            const block: Record<string, unknown> = {
              type: "tool_result",
              tool_use_id: tr.toolCallId,
              content: tr.content,
              is_error: Boolean(tr.isError),
            };
            // Cache the multi-turn prefix on the latest tool result (90% input discount on next turn)
            if (isLastToolTurn && tri === msg.toolResults!.length - 1) {
              block.cache_control = { type: "ephemeral" };
            }
            return block;
          }),
        });
      }
    }

    // Anthropic API 2026-10-21 removes temperature/top_p/top_k globally (sending them returns 400).
    // Bound adaptive thinking effort by tier to avoid burning high-effort reasoning tokens on boilerplate.
    const anthropicEffort =
      tier === "reasoning" ? "high" : tier === "coding" ? "medium" : "low";
    const body: Record<string, unknown> = {
      model: activeModel,
      max_tokens: Math.max(maxTokens, 16384),
      system: systemBlocks,
      messages: anthropicMessages,
      output_config: { effort: anthropicEffort },
    };
    if (tools.length > 0) {
      body.tools = tools.map((t, idx) => {
        const def: Record<string, unknown> = {
          name: t.name,
          description: t.description,
          input_schema: t.inputSchema,
        };
        if (idx === tools.length - 1) {
          def.cache_control = { type: "ephemeral" };
        }
        return def;
      });
    }

    const response = await fetchWithTransientRetry("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2026-10-21",
      },
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Anthropic API error (${response.status}): ${errText.slice(0, 400)}`);
    }

    const data = (await response.json()) as {
      content?: Array<Record<string, unknown>>;
      usage?: {
        input_tokens?: number;
        output_tokens?: number;
        cache_read_input_tokens?: number;
        cache_creation_input_tokens?: number;
      };
      stop_reason?: string;
    };

    const blocks = Array.isArray(data.content) ? data.content : [];
    const text = blocks
      .filter((b) => b.type === "text" && typeof b.text === "string")
      .map((b) => b.text as string)
      .join("\n");
    const toolCalls: ToolCallRequest[] = blocks
      .filter((b) => b.type === "tool_use" && typeof b.name === "string" && b.name.length > 0)
      .map((b) => ({
        id: String(b.id || `tc_${crypto.randomUUID()}`),
        name: String(b.name),
        input: b.input && typeof b.input === "object" ? (b.input as Record<string, unknown>) : {},
      }));

    return {
      text,
      toolCalls,
      rawAnthropicContent: blocks,
      inputTokens: data.usage?.input_tokens || 0,
      outputTokens: data.usage?.output_tokens || 0,
      cacheReadTokens: data.usage?.cache_read_input_tokens || 0,
      cacheCreationTokens: data.usage?.cache_creation_input_tokens || 0,
      providerUsed: "anthropic",
      modelUsed: activeModel,
      stopReason: data.stop_reason,
    };
  }

  if (provider === "openai") {
    const apiKey = config.openaiApiKey || process.env.OPENAI_API_KEY || "";
    if (!apiKey) throw new Error("OpenAI API key is not configured.");

    const isModernReasoning =
      activeModel.startsWith("o1") ||
      activeModel.startsWith("o3") ||
      activeModel.startsWith("o4") ||
      activeModel.startsWith("gpt-5") ||
      activeModel.startsWith("gpt-6");
    // Place shared cacheablePrefix first so OpenAI's automatic prefix cache hits across personas.
    const fullSystem = cacheablePrefix ? `${cacheablePrefix}\n\n${systemPrompt}` : systemPrompt;

    // GPT-5 / GPT-6 / o-series reasoning models require the Responses API (/v1/responses)
    // to combine built-in reasoning with function tool calls cleanly.
    if (isModernReasoning) {
      const inputItems: Array<Record<string, unknown>> = [];
      for (const msg of messages) {
        if (msg.role === "user") {
          inputItems.push({ role: "user", content: msg.text || "" });
        } else if (msg.role === "assistant") {
          if (msg.rawOpenAiOutput && msg.rawOpenAiOutput.length > 0) {
            inputItems.push(...msg.rawOpenAiOutput);
          } else {
            if (msg.text && msg.text.trim()) {
              inputItems.push({ role: "assistant", content: msg.text });
            }
            for (const tc of msg.toolCalls || []) {
              inputItems.push({
                type: "function_call",
                call_id: tc.id,
                name: tc.name,
                arguments: JSON.stringify(tc.input),
              });
            }
          }
        } else if (msg.role === "tool" && msg.toolResults) {
          for (const tr of msg.toolResults) {
            inputItems.push({
              type: "function_call_output",
              call_id: tr.toolCallId,
              output: tr.content,
            });
          }
        }
      }

      const body: Record<string, unknown> = {
        model: activeModel,
        instructions: fullSystem,
        input: inputItems,
        max_output_tokens: Math.max(maxTokens, 16384),
        reasoning: { effort: tier === "reasoning" ? "medium" : "low" },
      };
      if (tools.length > 0) {
        body.tools = tools.map((t) => ({
          type: "function",
          name: t.name,
          description: t.description,
          parameters: t.inputSchema,
        }));
        body.tool_choice = "auto";
      }

      const response = await fetchWithTransientRetry("https://api.openai.com/v1/responses", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        const errText = await response.text();
        throw new Error(`OpenAI Responses API error (${response.status}): ${errText.slice(0, 400)}`);
      }

      const data = (await response.json()) as {
        status?: string;
        output_text?: string;
        output?: Array<Record<string, unknown>>;
        usage?: {
          input_tokens?: number;
          output_tokens?: number;
          input_tokens_details?: { cached_tokens?: number };
        };
      };

      const outputItems = Array.isArray(data.output) ? data.output : [];
      const extractedTextParts: string[] = [];
      const toolCalls: ToolCallRequest[] = [];

      for (const item of outputItems) {
        if (item.type === "message" && Array.isArray(item.content)) {
          for (const part of item.content as Array<Record<string, unknown>>) {
            if (part.type === "output_text" && typeof part.text === "string") {
              extractedTextParts.push(part.text);
            }
          }
        } else if (item.type === "function_call" && typeof item.name === "string") {
          let parsedArgs: Record<string, unknown>;
          try {
            parsedArgs =
              typeof item.arguments === "string"
                ? (JSON.parse(item.arguments) as Record<string, unknown>)
                : ((item.arguments as Record<string, unknown>) || {});
          } catch {
            parsedArgs = {};
          }
          toolCalls.push({
            id: String(item.call_id || item.id || `tc_${crypto.randomUUID()}`),
            name: String(item.name),
            input: parsedArgs,
          });
        }
      }

      const text =
        extractedTextParts.length > 0
          ? extractedTextParts.join("\n")
          : typeof data.output_text === "string"
            ? data.output_text
            : "";

      return {
        text,
        toolCalls,
        rawOpenAiOutput: outputItems,
        inputTokens: data.usage?.input_tokens || 0,
        outputTokens: data.usage?.output_tokens || 0,
        cacheReadTokens: data.usage?.input_tokens_details?.cached_tokens || 0,
        providerUsed: "openai",
        modelUsed: activeModel,
        stopReason: data.status,
      };
    }

    const openaiMessages: Array<Record<string, unknown>> = [
      { role: "system", content: fullSystem },
    ];
    for (const msg of messages) {
      if (msg.role === "user") {
        openaiMessages.push({ role: "user", content: msg.text || "" });
      } else if (msg.role === "assistant") {
        const entry: Record<string, unknown> = { role: "assistant", content: msg.text || null };
        if (msg.toolCalls && msg.toolCalls.length > 0) {
          entry.tool_calls = msg.toolCalls.map((tc) => ({
            id: tc.id,
            type: "function",
            function: { name: tc.name, arguments: JSON.stringify(tc.input) },
          }));
        }
        openaiMessages.push(entry);
      } else if (msg.role === "tool" && msg.toolResults) {
        for (const tr of msg.toolResults) {
          openaiMessages.push({ role: "tool", tool_call_id: tr.toolCallId, content: tr.content });
        }
      }
    }

    const body: Record<string, unknown> = {
      model: activeModel,
      messages: openaiMessages,
      temperature,
      max_tokens: maxTokens,
    };
    if (tools.length > 0) {
      body.tools = tools.map((t) => ({
        type: "function",
        function: { name: t.name, description: t.description, parameters: t.inputSchema },
      }));
      body.tool_choice = "auto";
    }

    const response = await fetchWithTransientRetry("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`OpenAI API error (${response.status}): ${errText.slice(0, 400)}`);
    }

    const data = (await response.json()) as {
      choices?: Array<{
        finish_reason?: string;
        message?: {
          content?: string;
          tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string | Record<string, unknown> } }>;
        };
      }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        prompt_tokens_details?: { cached_tokens?: number };
      };
    };

    const choice = data.choices?.[0];
    const message = choice?.message || {};
    const toolCalls: ToolCallRequest[] = Array.isArray(message.tool_calls)
      ? message.tool_calls.map((tc) => {
          let parsedArgs: Record<string, unknown>;
          try {
            parsedArgs =
              typeof tc.function?.arguments === "string"
                ? (JSON.parse(tc.function.arguments) as Record<string, unknown>)
                : ((tc.function?.arguments as Record<string, unknown>) || {});
          } catch {
            parsedArgs = {};
          }
          return {
            id: String(tc.id || `tc_${crypto.randomUUID()}`),
            name: String(tc.function?.name || ""),
            input: parsedArgs,
          };
        })
      : [];

    return {
      text: message.content || "",
      toolCalls,
      inputTokens: data.usage?.prompt_tokens || 0,
      outputTokens: data.usage?.completion_tokens || 0,
      cacheReadTokens: data.usage?.prompt_tokens_details?.cached_tokens || 0,
      providerUsed: "openai",
      modelUsed: activeModel,
      stopReason: choice?.finish_reason,
    };
  }

  // Google Gemini
  const apiKey = config.googleApiKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "";
  if (!apiKey) throw new Error("Google Gemini API key is not configured.");

  // Place shared cacheablePrefix first for optimal implicit prefix caching.
  const fullSystem = cacheablePrefix ? `${cacheablePrefix}\n\n${systemPrompt}` : systemPrompt;
  const contents: Array<Record<string, unknown>> = [];

  for (const msg of messages) {
    if (msg.role === "user") {
      contents.push({ role: "user", parts: [{ text: msg.text || "" }] });
    } else if (msg.role === "assistant") {
      if (msg.rawGeminiParts && msg.rawGeminiParts.length > 0) {
        contents.push({ role: "model", parts: msg.rawGeminiParts });
      } else {
        const parts: Array<Record<string, unknown>> = [];
        if (msg.text && msg.text.trim()) parts.push({ text: msg.text });
        for (const tc of msg.toolCalls || []) {
          parts.push({ functionCall: { name: tc.name, args: tc.input } });
        }
        contents.push({ role: "model", parts });
      }
    } else if (msg.role === "tool" && msg.toolResults) {
      contents.push({
        role: "user",
        parts: msg.toolResults.map((tr) => ({
          functionResponse: {
            name: tr.name,
            response: { result: tr.content, isError: Boolean(tr.isError) },
          },
        })),
      });
    }
  }

  const isGeminiThinkingModel =
    activeModel.startsWith("gemini-3") ||
    activeModel.startsWith("gemini-4") ||
    activeModel.startsWith("gemini-2.5");

  const generationConfig: Record<string, unknown> = {
    temperature,
    maxOutputTokens: Math.max(maxTokens, 16384),
  };
  if (isGeminiThinkingModel) {
    // Bound thinking level so Gemini 3/4 responds cleanly within serverless step budgets
    generationConfig.thinkingConfig = {
      thinkingLevel: tier === "reasoning" ? "medium" : "low",
    };
  }

  const requestBody: Record<string, unknown> = {
    systemInstruction: { parts: [{ text: fullSystem }] },
    contents,
    generationConfig,
  };
  if (tools.length > 0) {
    requestBody.tools = [
      {
        functionDeclarations: tools.map((t) => ({
          name: t.name,
          description: t.description,
          parameters: t.inputSchema,
        })),
      },
    ];
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(activeModel)}:generateContent`;
  const response = await fetchWithTransientRetry(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    body: JSON.stringify(requestBody),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Google Gemini API error (${response.status}): ${errText.slice(0, 400)}`);
  }

  const data = (await response.json()) as {
    candidates?: Array<{
      finishReason?: string;
      content?: {
        parts?: Array<Record<string, unknown>>;
      };
    }>;
    usageMetadata?: {
      promptTokenCount?: number;
      candidatesTokenCount?: number;
      cachedContentTokenCount?: number;
    };
  };

  const parts = data.candidates?.[0]?.content?.parts || [];
  const text = parts
    .filter((p) => !p.thought && typeof p.text === "string")
    .map((p) => p.text as string)
    .join("\n");
  const toolCalls: ToolCallRequest[] = parts
    .filter((p) => {
      const fc = p.functionCall as { name?: string } | undefined;
      return Boolean(fc?.name);
    })
    .map((p, idx) => {
      const fc = p.functionCall as { name?: string; args?: Record<string, unknown> };
      return {
        id: `gemini_tc_${Date.now()}_${idx}`,
        name: String(fc.name),
        input: fc.args && typeof fc.args === "object" ? fc.args : {},
      };
    });

  return {
    text,
    toolCalls,
    rawGeminiParts: parts,
    inputTokens: data.usageMetadata?.promptTokenCount || 0,
    outputTokens: data.usageMetadata?.candidatesTokenCount || 0,
    cacheReadTokens: data.usageMetadata?.cachedContentTokenCount || 0,
    providerUsed: "google",
    modelUsed: activeModel,
    stopReason: data.candidates?.[0]?.finishReason,
  };
}
