import {
  callLlmWithTools,
  type AgentToolTurnMessage,
  type ProviderConfig
} from "./llmClient";
import {
  SANDBOX_CODING_TOOLS,
  applySurgicalEdit,
  executeSandboxTool
} from "./sandboxTools";
import { extractJsonBlock } from "./pathSafety";

export interface AgentLoopOptions {
  projectId: string;
  projectDir: string;
  language: string;
  agentName: string;
  systemPrompt: string;
  cacheablePrefix?: string;
  initialPrompt: string;
  providerConfig: ProviderConfig;
  temperature?: number;
  maxTurns?: number;
  isCancelled: () => boolean;
  validateOllamaUrl: (url: string) => boolean;
  addLog: (agent: string, message: string, type?: "info" | "success" | "warning" | "error") => Promise<void>;
  onTokenUsage?: (inputTokens: number, outputTokens: number) => Promise<void>;
  onTrace?: (agentName: string, prompt: string, output: string, inputTokens: number, outputTokens: number) => void;
  fallbackTextCall?: (systemPrompt: string, userPrompt: string) => Promise<{ text: string; inputTokens: number; outputTokens: number }>;
}

export interface AgentLoopResult {
  summary: string;
  modifiedFiles: string[];
  turnsUsed: number;
  usedFallback: boolean;
}

const MAX_TOOL_RESULT_CHARS = 12_000;
const MAX_HISTORY_CHARS = 48_000;
const READ_ONLY_TOOLS = new Set(["list_files", "read_file"]);

export function boundToolResultContent(content: string, maxChars: number = MAX_TOOL_RESULT_CHARS): string {
  if (!content || content.length <= maxChars) return content;
  const headChars = Math.floor(maxChars * 0.7);
  const tailChars = maxChars - headChars - 80;
  return `${content.slice(0, headChars)}\n\n...[truncated ${content.length - headChars - tailChars} chars]...\n\n${content.slice(-tailChars)}`;
}

export function compactMessageHistory(messages: AgentToolTurnMessage[], maxTotalChars: number = MAX_HISTORY_CHARS): void {
  const estimateSize = () =>
    messages.reduce((sum, m) => {
      let len = m.text?.length || 0;
      if (m.toolResults) {
        for (const tr of m.toolResults) len += tr.content.length;
      }
      return sum + len;
    }, 0);

  if (estimateSize() <= maxTotalChars) return;

  // Compact older tool results while preserving the initial prompt (index 0) and the most recent 4 messages verbatim
  const preserveFrom = Math.max(1, messages.length - 4);
  for (let i = 1; i < preserveFrom && estimateSize() > maxTotalChars; i++) {
    const msg = messages[i];
    if (msg.role === "tool" && msg.toolResults) {
      msg.toolResults = msg.toolResults.map(tr =>
        tr.content.length > 600
          ? { ...tr, content: `${tr.content.slice(0, 400)}\n...[compacted earlier ${tr.name} output (${tr.content.length} chars)]` }
          : tr
      );
    }
  }
}

/**
 * Phase 3: Tool-using agentic coding & surgical repair loop.
 * The agent inspects workspace files via read_file/list_files, applies surgical diffs via edit_file,
 * and verifies fixes immediately with run_check (build/lint/test/security_scan).
 * Automatically falls back to structured JSON surgical patch edits if the provider/model rejects tool calling.
 */
export async function runToolUsingAgentLoop(options: AgentLoopOptions): Promise<AgentLoopResult> {
  const {
    projectDir,
    language,
    agentName,
    systemPrompt,
    cacheablePrefix,
    initialPrompt,
    providerConfig,
    temperature = 0.15,
    maxTurns = 8,
    isCancelled,
    validateOllamaUrl,
    addLog,
    onTokenUsage,
    onTrace,
    fallbackTextCall
  } = options;

  const modifiedFiles = new Set<string>();
  const messages: AgentToolTurnMessage[] = [
    { role: "user", text: initialPrompt }
  ];

  let finalSummary = "";
  let turnsUsed = 0;

  try {
    for (let turn = 1; turn <= maxTurns; turn++) {
      if (isCancelled()) {
        throw new Error("SWARM_CANCELLED");
      }
      turnsUsed = turn;

      compactMessageHistory(messages);

      const response = await callLlmWithTools({
        config: providerConfig,
        systemPrompt,
        cacheablePrefix,
        messages,
        tools: SANDBOX_CODING_TOOLS,
        temperature,
        maxTokens: 8192,
        validateOllamaUrl
      });

      if (onTokenUsage && (response.inputTokens > 0 || response.outputTokens > 0)) {
        await onTokenUsage(response.inputTokens, response.outputTokens);
      }
      if (onTrace) {
        onTrace(
          `${agentName} (Tool Turn ${turn})`,
          turn === 1 ? initialPrompt : JSON.stringify(messages[messages.length - 1]),
          response.text || JSON.stringify(response.toolCalls),
          response.inputTokens,
          response.outputTokens
        );
      }

      if (response.cacheReadTokens && response.cacheReadTokens > 0) {
        await addLog(
          agentName,
          `[Prompt Cache] Reused ${response.cacheReadTokens.toLocaleString()} cached input tokens on turn ${turn}.`,
          "info"
        );
      }

      messages.push({
        role: "assistant",
        text: response.text,
        toolCalls: response.toolCalls
      });

      // No tool calls -> agent completed its work
      if (!response.toolCalls || response.toolCalls.length === 0) {
        finalSummary = response.text || "Agent completed verification and repairs.";
        break;
      }

      const toolResults: Array<{
        toolCallId: string;
        name: string;
        content: string;
        isError?: boolean;
      }> = [];

      // Execute read-only tool batches concurrently for lower latency; serialize mutating/check calls
      const allReadOnly = response.toolCalls.length > 1 && response.toolCalls.every(tc => READ_ONLY_TOOLS.has(tc.name));

      if (allReadOnly) {
        const parallelResults = await Promise.all(
          response.toolCalls.map(async (tc) => {
            const targetHint = tc.input?.path || tc.input?.check || "";
            await addLog(agentName, `[Tool ${turn}/${maxTurns}] ${tc.name}(${targetHint})`, "info");
            const execRes = await executeSandboxTool(projectDir, language, tc.name, tc.input, agentName);
            return {
              toolCallId: tc.id,
              name: tc.name,
              content: boundToolResultContent(execRes.content),
              isError: execRes.isError
            };
          })
        );
        toolResults.push(...parallelResults);
      } else {
        for (const tc of response.toolCalls) {
          if (isCancelled()) {
            throw new Error("SWARM_CANCELLED");
          }
          const targetHint = tc.input?.path || tc.input?.check || "";
          await addLog(
            agentName,
            `[Tool ${turn}/${maxTurns}] ${tc.name}(${targetHint})`,
            "info"
          );

          const execRes = await executeSandboxTool(projectDir, language, tc.name, tc.input, agentName);
          if (execRes.modifiedFile) {
            modifiedFiles.add(execRes.modifiedFile);
          }
          toolResults.push({
            toolCallId: tc.id,
            name: tc.name,
            content: boundToolResultContent(execRes.content),
            isError: execRes.isError
          });
        }
      }

      messages.push({
        role: "tool",
        toolResults
      });
    }

    return {
      summary: finalSummary || `Completed ${turnsUsed} tool turns; modified ${modifiedFiles.size} file(s).`,
      modifiedFiles: Array.from(modifiedFiles),
      turnsUsed,
      usedFallback: false
    };
  } catch (err: any) {
    if (err.message === "SWARM_CANCELLED") {
      throw err;
    }

    // Fallback: if provider/model does not support native tool calling, request structured JSON surgical edits
    if (fallbackTextCall) {
      await addLog(
        agentName,
        `Native tool-calling unavailable (${String(err.message || "").slice(0, 100)}). Falling back to structured surgical JSON patch mode...`,
        "warning"
      );

      const patchPrompt = `${initialPrompt}

Return ONLY valid JSON listing surgical search-and-replace edits to apply:
{
  "summary": "Brief description of root cause and fix",
  "edits": [
    {
      "path": "relative/path/to/file.ext",
      "oldText": "exact existing snippet to replace",
      "newText": "corrected replacement snippet"
    }
  ]
}`;

      const fallbackRes = await fallbackTextCall(systemPrompt, patchPrompt);
      if (onTokenUsage && (fallbackRes.inputTokens > 0 || fallbackRes.outputTokens > 0)) {
        await onTokenUsage(fallbackRes.inputTokens, fallbackRes.outputTokens);
      }

      try {
        const parsed = JSON.parse(extractJsonBlock(fallbackRes.text));
        const edits = Array.isArray(parsed?.edits) ? parsed.edits : [];
        for (const edit of edits) {
          if (edit && typeof edit.path === "string" && typeof edit.oldText === "string" && typeof edit.newText === "string") {
            const res = applySurgicalEdit(projectDir, edit.path, edit.oldText, edit.newText);
            if (res.modifiedFile) {
              modifiedFiles.add(res.modifiedFile);
            }
          }
        }
        return {
          summary: String(parsed?.summary || `Applied ${modifiedFiles.size} surgical patch(es).`),
          modifiedFiles: Array.from(modifiedFiles),
          turnsUsed: 1,
          usedFallback: true
        };
      } catch {
        return {
          summary: fallbackRes.text || "Fallback surgical patch returned no structured edits.",
          modifiedFiles: Array.from(modifiedFiles),
          turnsUsed: 1,
          usedFallback: true
        };
      }
    }

    throw err;
  }
}
