import crypto from "crypto";

export type ModelTier = "reasoning" | "coding" | "fast";

export interface ProviderConfig {
  provider: string;
  model: string;
  googleApiKey?: string;
  anthropicApiKey?: string;
  openaiApiKey?: string;
  ollamaIp?: string;
  fallbackProviders?: string[];
}

const DEFAULT_FALLBACK_MODELS: Record<string, string> = {
  google: "gemini-2.5-flash",
  anthropic: "claude-3-5-sonnet-20241022",
  openai: "gpt-4o",
  ollama: "qwen3-coder:latest"
};

/**
 * Resolves the ordered provider failover chain: starts with the active provider/model,
 * followed by any configured fallback providers that have credentials available.
 */
export function resolveFailoverChain(
  config: ProviderConfig
): Array<{ provider: string; model: string }> {
  const primaryProvider = (config.provider || "google").toLowerCase();
  const chain: Array<{ provider: string; model: string }> = [
    { provider: primaryProvider, model: config.model }
  ];
  const seen = new Set<string>([primaryProvider]);

  const candidates = Array.isArray(config.fallbackProviders) ? config.fallbackProviders : [];
  for (const raw of candidates) {
    const prov = String(raw || "").toLowerCase().trim();
    if (!prov || seen.has(prov)) continue;

    const hasCreds =
      (prov === "google" && Boolean(config.googleApiKey || process.env.GEMINI_API_KEY)) ||
      (prov === "anthropic" && Boolean(config.anthropicApiKey || process.env.ANTHROPIC_API_KEY)) ||
      (prov === "openai" && Boolean(config.openaiApiKey || process.env.OPENAI_API_KEY)) ||
      (prov === "ollama" && Boolean(config.ollamaIp || process.env.OLLAMA_IP || process.env.OLLAMA_HOST));

    if (hasCreds && DEFAULT_FALLBACK_MODELS[prov]) {
      seen.add(prov);
      chain.push({ provider: prov, model: DEFAULT_FALLBACK_MODELS[prov] });
    }
  }
  return chain;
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

export interface LlmToolCallResponse {
  text: string;
  toolCalls: ToolCallRequest[];
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
  stopReason?: string;
}

const DEFAULT_TIMEOUT_MS = 180_000;
const RETRYABLE_HTTP_STATUSES = new Set([429, 500, 502, 503, 529]);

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
      if (attempt === maxAttempts) {
        throw err;
      }
      const delayMs = Math.min(1500 * Math.pow(2, attempt - 1), 10_000);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Transient fetch failure");
}

/**
 * Tiered model routing: uses the configured primary model for reasoning/coding tasks,
 * and routes lightweight tasks (e.g. documentation, summarization) to fast/low-cost models
 * unless model routing is explicitly disabled via ENABLE_MODEL_ROUTING=false.
 */
export function selectModelForTier(
  provider: string,
  primaryModel: string,
  tier: ModelTier = "coding"
): string {
  if (tier !== "fast" || process.env.ENABLE_MODEL_ROUTING === "false") {
    return primaryModel;
  }

  const p = (provider || "google").toLowerCase();
  if (p === "anthropic") {
    return "claude-3-5-haiku-20241022";
  }
  if (p === "openai") {
    return "gpt-4o-mini";
  }
  if (p === "google") {
    return "gemini-2.5-flash";
  }
  // Ollama runs locally with a single loaded model; avoid thrashing VRAM with a second model
  return primaryModel;
}

/**
 * Invokes the configured LLM provider with native tool calling, prompt caching,
 * and automatic cross-provider failover if the primary provider suffers a rate limit or outage.
 */
export async function callLlmWithTools(params: {
  config: ProviderConfig;
  systemPrompt: string;
  cacheablePrefix?: string;
  messages: AgentToolTurnMessage[];
  tools: ToolDefinition[];
  temperature?: number;
  maxTokens?: number;
  validateOllamaUrl: (url: string) => boolean;
}): Promise<LlmToolCallResponse> {
  const chain = resolveFailoverChain(params.config);
  let lastError: unknown = null;

  for (let i = 0; i < chain.length; i++) {
    const candidate = chain[i];
    try {
      return await callSingleProviderWithTools({
        ...params,
        config: {
          ...params.config,
          provider: candidate.provider,
          model: candidate.model
        }
      });
    } catch (err) {
      lastError = err;
      if (i < chain.length - 1) {
        console.warn(
          `[LlmFailover] Provider '${candidate.provider}' (${candidate.model}) failed: ${
            err instanceof Error ? err.message : String(err)
          }. Failing over to '${chain[i + 1].provider}' (${chain[i + 1].model}).`
        );
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error("All configured LLM providers failed.");
}

async function callSingleProviderWithTools(params: {
  config: ProviderConfig;
  systemPrompt: string;
  cacheablePrefix?: string;
  messages: AgentToolTurnMessage[];
  tools: ToolDefinition[];
  temperature?: number;
  maxTokens?: number;
  validateOllamaUrl: (url: string) => boolean;
}): Promise<LlmToolCallResponse> {
  const {
    config,
    systemPrompt,
    cacheablePrefix,
    messages,
    tools,
    temperature = 0.2,
    maxTokens = 8192,
    validateOllamaUrl
  } = params;

  const provider = (config.provider || "google").toLowerCase();
  const activeModel = config.model;

  if (provider === "anthropic") {
    const anthropicKey = config.anthropicApiKey || process.env.ANTHROPIC_API_KEY || "";
    const systemBlocks: Array<Record<string, unknown>> = [
      { type: "text", text: systemPrompt }
    ];
    if (cacheablePrefix && cacheablePrefix.trim().length > 0) {
      systemBlocks.push({
        type: "text",
        text: cacheablePrefix,
        cache_control: { type: "ephemeral" }
      });
    }

    const anthropicMessages: Array<Record<string, unknown>> = [];
    for (const msg of messages) {
      if (msg.role === "user") {
        anthropicMessages.push({ role: "user", content: msg.text || "" });
      } else if (msg.role === "assistant") {
        const blocks: Array<Record<string, unknown>> = [];
        if (msg.text && msg.text.trim()) {
          blocks.push({ type: "text", text: msg.text });
        }
        for (const tc of msg.toolCalls || []) {
          blocks.push({
            type: "tool_use",
            id: tc.id,
            name: tc.name,
            input: tc.input
          });
        }
        anthropicMessages.push({
          role: "assistant",
          content: blocks.length > 0 ? blocks : [{ type: "text", text: "" }]
        });
      } else if (msg.role === "tool" && msg.toolResults && msg.toolResults.length > 0) {
        anthropicMessages.push({
          role: "user",
          content: msg.toolResults.map(tr => ({
            type: "tool_result",
            tool_use_id: tr.toolCallId,
            content: tr.content,
            is_error: Boolean(tr.isError)
          }))
        });
      }
    }

    const body: Record<string, unknown> = {
      model: activeModel,
      max_tokens: maxTokens,
      temperature,
      system: systemBlocks,
      tools: tools.map(t => ({
        name: t.name,
        description: t.description,
        input_schema: t.inputSchema
      })),
      messages: anthropicMessages
    };

    const response = await fetchWithTransientRetry("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": anthropicKey,
        "anthropic-version": "2023-06-01"
      },
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
      body: JSON.stringify(body)
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Anthropic tool API returned status ${response.status}: ${errorText}`);
    }

    const data = await response.json() as any;
    const contentBlocks: any[] = Array.isArray(data.content) ? data.content : [];
    const text = contentBlocks
      .filter(b => b.type === "text" && b.text)
      .map(b => b.text)
      .join("\n");
    const toolCalls: ToolCallRequest[] = contentBlocks
      .filter(b => b.type === "tool_use")
      .map(b => ({
        id: String(b.id || `tc_${crypto.randomUUID()}`),
        name: String(b.name),
        input: (b.input && typeof b.input === "object") ? b.input : {}
      }));

    return {
      text,
      toolCalls,
      inputTokens: data.usage?.input_tokens || 0,
      outputTokens: data.usage?.output_tokens || 0,
      cacheReadTokens: data.usage?.cache_read_input_tokens || 0,
      cacheCreationTokens: data.usage?.cache_creation_input_tokens || 0,
      stopReason: data.stop_reason
    };
  }

  if (provider === "openai") {
    const openaiKey = config.openaiApiKey || process.env.OPENAI_API_KEY || "";
    const isReasoning = activeModel === "o1" || activeModel === "o3-mini";
    const fullSystem = cacheablePrefix
      ? `${systemPrompt}\n\n${cacheablePrefix}`
      : systemPrompt;

    const openaiMessages: Array<Record<string, unknown>> = [
      { role: isReasoning ? "developer" : "system", content: fullSystem }
    ];

    for (const msg of messages) {
      if (msg.role === "user") {
        openaiMessages.push({ role: "user", content: msg.text || "" });
      } else if (msg.role === "assistant") {
        const assistantMsg: Record<string, unknown> = {
          role: "assistant",
          content: msg.text || null
        };
        if (msg.toolCalls && msg.toolCalls.length > 0) {
          assistantMsg.tool_calls = msg.toolCalls.map(tc => ({
            id: tc.id,
            type: "function",
            function: {
              name: tc.name,
              arguments: JSON.stringify(tc.input)
            }
          }));
        }
        openaiMessages.push(assistantMsg);
      } else if (msg.role === "tool" && msg.toolResults) {
        for (const tr of msg.toolResults) {
          openaiMessages.push({
            role: "tool",
            tool_call_id: tr.toolCallId,
            content: tr.content
          });
        }
      }
    }

    const body: Record<string, unknown> = {
      model: activeModel,
      messages: openaiMessages,
      tools: tools.map(t => ({
        type: "function",
        function: {
          name: t.name,
          description: t.description,
          parameters: t.inputSchema
        }
      })),
      tool_choice: "auto"
    };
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
        "Authorization": `Bearer ${openaiKey}`
      },
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
      body: JSON.stringify(body)
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`OpenAI tool API returned status ${response.status}: ${errorText}`);
    }

    const data = await response.json() as any;
    const choice = data.choices?.[0];
    const message = choice?.message || {};
    const toolCalls: ToolCallRequest[] = Array.isArray(message.tool_calls)
      ? message.tool_calls.map((tc: any) => {
          let parsedArgs: Record<string, unknown> = {};
          try {
            parsedArgs = typeof tc.function?.arguments === "string"
              ? JSON.parse(tc.function.arguments)
              : (tc.function?.arguments || {});
          } catch {
            parsedArgs = {};
          }
          return {
            id: String(tc.id || `tc_${crypto.randomUUID()}`),
            name: String(tc.function?.name || ""),
            input: parsedArgs
          };
        })
      : [];

    return {
      text: message.content || "",
      toolCalls,
      inputTokens: data.usage?.prompt_tokens || 0,
      outputTokens: data.usage?.completion_tokens || 0,
      cacheReadTokens: data.usage?.prompt_tokens_details?.cached_tokens || 0,
      stopReason: choice?.finish_reason
    };
  }

  if (provider === "google") {
    const googleKey = config.googleApiKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "";
    const fullSystem = cacheablePrefix
      ? `${systemPrompt}\n\n${cacheablePrefix}`
      : systemPrompt;

    const contents: Array<Record<string, unknown>> = [];
    for (const msg of messages) {
      if (msg.role === "user") {
        contents.push({ role: "user", parts: [{ text: msg.text || "" }] });
      } else if (msg.role === "assistant") {
        const parts: Array<Record<string, unknown>> = [];
        if (msg.text && msg.text.trim()) {
          parts.push({ text: msg.text });
        }
        for (const tc of msg.toolCalls || []) {
          parts.push({
            functionCall: {
              name: tc.name,
              args: tc.input
            }
          });
        }
        contents.push({ role: "model", parts });
      } else if (msg.role === "tool" && msg.toolResults) {
        contents.push({
          role: "user",
          parts: msg.toolResults.map(tr => ({
            functionResponse: {
              name: tr.name,
              response: { result: tr.content, isError: Boolean(tr.isError) }
            }
          }))
        });
      }
    }

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(activeModel)}:generateContent`;
    const response = await fetchWithTransientRetry(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": googleKey
      },
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: fullSystem }] },
        contents,
        tools: [{
          functionDeclarations: tools.map(t => ({
            name: t.name,
            description: t.description,
            parameters: t.inputSchema
          }))
        }],
        generationConfig: {
          temperature,
          maxOutputTokens: maxTokens
        }
      })
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Google Gemini tool API returned status ${response.status}: ${errorText}`);
    }

    const data = await response.json() as any;
    const parts: any[] = data.candidates?.[0]?.content?.parts || [];
    const text = parts
      .filter(p => !p.thought && typeof p.text === "string")
      .map(p => p.text)
      .join("\n");
    const toolCalls: ToolCallRequest[] = parts
      .filter(p => p.functionCall)
      .map((p, idx) => ({
        id: `gemini_tc_${Date.now()}_${idx}`,
        name: String(p.functionCall.name),
        input: (p.functionCall.args && typeof p.functionCall.args === "object") ? p.functionCall.args : {}
      }));

    return {
      text,
      toolCalls,
      inputTokens: data.usageMetadata?.promptTokenCount || 0,
      outputTokens: data.usageMetadata?.candidatesTokenCount || 0,
      cacheReadTokens: data.usageMetadata?.cachedContentTokenCount || 0,
      stopReason: data.candidates?.[0]?.finishReason
    };
  }

  // Ollama provider with native tool calling support
  const ollamaBaseUrl = config.ollamaIp || "http://localhost:11434";
  if (!validateOllamaUrl(ollamaBaseUrl)) {
    throw new Error("Invalid or disallowed Ollama endpoint URL.");
  }
  const fullSystem = cacheablePrefix
    ? `${systemPrompt}\n\n${cacheablePrefix}`
    : systemPrompt;

  const ollamaMessages: Array<Record<string, unknown>> = [
    { role: "system", content: fullSystem }
  ];
  for (const msg of messages) {
    if (msg.role === "user") {
      ollamaMessages.push({ role: "user", content: msg.text || "" });
    } else if (msg.role === "assistant") {
      ollamaMessages.push({
        role: "assistant",
        content: msg.text || "",
        ...(msg.toolCalls && msg.toolCalls.length > 0
          ? {
              tool_calls: msg.toolCalls.map(tc => ({
                function: { name: tc.name, arguments: tc.input }
              }))
            }
          : {})
      });
    } else if (msg.role === "tool" && msg.toolResults) {
      for (const tr of msg.toolResults) {
        ollamaMessages.push({ role: "tool", content: tr.content });
      }
    }
  }

  const response = await fetchWithTransientRetry(`${ollamaBaseUrl.replace(/\/+$/, "")}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    body: JSON.stringify({
      model: activeModel,
      messages: ollamaMessages,
      tools: tools.map(t => ({
        type: "function",
        function: {
          name: t.name,
          description: t.description,
          parameters: t.inputSchema
        }
      })),
      options: { temperature, num_predict: maxTokens },
      stream: false
    })
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Ollama tool API returned status ${response.status}: ${errorText}`);
  }

  const data = await response.json() as any;
  const rawCalls: any[] = data.message?.tool_calls || [];
  const toolCalls: ToolCallRequest[] = rawCalls.map((tc, idx) => ({
    id: `ollama_tc_${Date.now()}_${idx}`,
    name: String(tc.function?.name || ""),
    input: (tc.function?.arguments && typeof tc.function.arguments === "object")
      ? tc.function.arguments
      : {}
  }));

  return {
    text: data.message?.content || "",
    toolCalls,
    inputTokens: data.prompt_eval_count || 0,
    outputTokens: data.eval_count || 0
  };
}
