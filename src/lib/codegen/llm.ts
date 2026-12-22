import crypto from "crypto";

export type ModelTier = "reasoning" | "coding" | "fast";

export interface ProviderConfig {
  provider: "anthropic" | "google" | "openai";
  model: string;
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
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
  providerUsed: string;
  modelUsed: string;
  stopReason?: string;
}

const DEFAULT_FALLBACK_MODELS: Record<string, string> = {
  anthropic: "claude-sonnet-4-5-20250929",
  google: "gemini-2.5-flash",
  openai: "gpt-4o",
};

const DEFAULT_TIMEOUT_MS = 180_000;
const RETRYABLE_HTTP_STATUSES = new Set([429, 500, 502, 503, 529]);

export function selectModelForTier(
  provider: string,
  primaryModel: string,
  tier: ModelTier = "coding"
): string {
  if (tier !== "fast" || process.env.ENABLE_MODEL_ROUTING === "false") {
    return primaryModel;
  }
  const p = provider.toLowerCase();
  if (p === "anthropic") return "claude-3-5-haiku-20241022";
  if (p === "openai") return "gpt-4o-mini";
  if (p === "google") return "gemini-2.5-flash";
  return primaryModel;
}

export function resolveFailoverChain(
  config: ProviderConfig,
  tier: ModelTier = "coding"
): Array<{ provider: "anthropic" | "google" | "openai"; model: string }> {
  const primaryProvider = config.provider;
  const primaryModel = selectModelForTier(primaryProvider, config.model, tier);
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
  temperature?: number;
  maxTokens?: number;
}): Promise<LlmResponse> {
  const chain = resolveFailoverChain(params.config, params.tier || "coding");
  let lastError: unknown = null;

  for (let i = 0; i < chain.length; i++) {
    const candidate = chain[i];
    try {
      return await callSingleProvider({
        ...params,
        config: {
          ...params.config,
          provider: candidate.provider,
          model: candidate.model,
        },
      });
    } catch (err) {
      lastError = err;
      if (i < chain.length - 1) {
        console.warn(
          `[LlmFailover] Provider '${candidate.provider}' (${candidate.model}) failed: ${
            err instanceof Error ? err.message : String(err)
          }. Failing over to '${chain[i + 1].provider}'.`
        );
      }
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("All configured LLM providers failed. Check your API keys in /admin.");
}

async function callSingleProvider(params: {
  config: ProviderConfig;
  systemPrompt: string;
  cacheablePrefix?: string;
  messages: AgentToolTurnMessage[];
  tools: ToolDefinition[];
  temperature?: number;
  maxTokens?: number;
}): Promise<LlmResponse> {
  const {
    config,
    systemPrompt,
    cacheablePrefix,
    messages,
    tools,
    temperature = 0.2,
    maxTokens = 8192,
  } = params;

  const provider = config.provider;
  const activeModel = config.model;

  if (provider === "anthropic") {
    const apiKey = config.anthropicApiKey || process.env.ANTHROPIC_API_KEY || "";
    if (!apiKey) throw new Error("Anthropic API key is not configured.");

    const systemBlocks: Array<Record<string, unknown>> = [{ type: "text", text: systemPrompt }];
    if (cacheablePrefix && cacheablePrefix.trim().length > 0) {
      systemBlocks.push({
        type: "text",
        text: cacheablePrefix,
        cache_control: { type: "ephemeral" },
      });
    }

    const anthropicMessages: Array<Record<string, unknown>> = [];
    for (const msg of messages) {
      if (msg.role === "user") {
        anthropicMessages.push({ role: "user", content: msg.text || "" });
      } else if (msg.role === "assistant") {
        const blocks: Array<Record<string, unknown>> = [];
        if (msg.text && msg.text.trim()) blocks.push({ type: "text", text: msg.text });
        for (const tc of msg.toolCalls || []) {
          blocks.push({ type: "tool_use", id: tc.id, name: tc.name, input: tc.input });
        }
        anthropicMessages.push({
          role: "assistant",
          content: blocks.length > 0 ? blocks : [{ type: "text", text: "" }],
        });
      } else if (msg.role === "tool" && msg.toolResults && msg.toolResults.length > 0) {
        anthropicMessages.push({
          role: "user",
          content: msg.toolResults.map((tr) => ({
            type: "tool_result",
            tool_use_id: tr.toolCallId,
            content: tr.content,
            is_error: Boolean(tr.isError),
          })),
        });
      }
    }

    const body: Record<string, unknown> = {
      model: activeModel,
      max_tokens: maxTokens,
      temperature,
      system: systemBlocks,
      messages: anthropicMessages,
    };
    if (tools.length > 0) {
      body.tools = tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.inputSchema,
      }));
    }

    const response = await fetchWithTransientRetry("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Anthropic API error (${response.status}): ${errText.slice(0, 400)}`);
    }

    const data = (await response.json()) as {
      content?: Array<{ type: string; text?: string; id?: string; name?: string; input?: Record<string, unknown> }>;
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
      .filter((b) => b.type === "tool_use" && b.name)
      .map((b) => ({
        id: String(b.id || `tc_${crypto.randomUUID()}`),
        name: String(b.name),
        input: b.input && typeof b.input === "object" ? b.input : {},
      }));

    return {
      text,
      toolCalls,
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

    const isReasoning = activeModel.startsWith("o1") || activeModel.startsWith("o3");
    const fullSystem = cacheablePrefix ? `${systemPrompt}\n\n${cacheablePrefix}` : systemPrompt;

    const openaiMessages: Array<Record<string, unknown>> = [
      { role: isReasoning ? "developer" : "system", content: fullSystem },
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
    };
    if (tools.length > 0) {
      body.tools = tools.map((t) => ({
        type: "function",
        function: { name: t.name, description: t.description, parameters: t.inputSchema },
      }));
      body.tool_choice = "auto";
    }
    if (isReasoning) {
      body.max_completion_tokens = maxTokens;
    } else {
      body.temperature = temperature;
      body.max_tokens = maxTokens;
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
          let parsedArgs: Record<string, unknown> = {};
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

  const fullSystem = cacheablePrefix ? `${systemPrompt}\n\n${cacheablePrefix}` : systemPrompt;
  const contents: Array<Record<string, unknown>> = [];

  for (const msg of messages) {
    if (msg.role === "user") {
      contents.push({ role: "user", parts: [{ text: msg.text || "" }] });
    } else if (msg.role === "assistant") {
      const parts: Array<Record<string, unknown>> = [];
      if (msg.text && msg.text.trim()) parts.push({ text: msg.text });
      for (const tc of msg.toolCalls || []) {
        parts.push({ functionCall: { name: tc.name, args: tc.input } });
      }
      contents.push({ role: "model", parts });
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

  const requestBody: Record<string, unknown> = {
    systemInstruction: { parts: [{ text: fullSystem }] },
    contents,
    generationConfig: {
      temperature,
      maxOutputTokens: maxTokens,
    },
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
        parts?: Array<{ thought?: boolean; text?: string; functionCall?: { name?: string; args?: Record<string, unknown> } }>;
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
    .filter((p) => Boolean(p.functionCall?.name))
    .map((p, idx) => ({
      id: `gemini_tc_${Date.now()}_${idx}`,
      name: String(p.functionCall?.name),
      input: p.functionCall?.args && typeof p.functionCall.args === "object" ? p.functionCall.args : {},
    }));

  return {
    text,
    toolCalls,
    inputTokens: data.usageMetadata?.promptTokenCount || 0,
    outputTokens: data.usageMetadata?.candidatesTokenCount || 0,
    cacheReadTokens: data.usageMetadata?.cachedContentTokenCount || 0,
    providerUsed: "google",
    modelUsed: activeModel,
    stopReason: data.candidates?.[0]?.finishReason,
  };
}
