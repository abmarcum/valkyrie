import {
  callLlmText,
  callLlmWithTools,
  type AgentToolTurnMessage,
  type ModelTier,
  type ProviderConfig,
  type ToolDefinition,
} from "./llm";
import { extractJsonBlock } from "./path-safety";
import { runStaticSecurityScan } from "./security-scan";
import { runAllQualityGates } from "./quality-gates";
import {
  appendRunLog,
  appendRunLogs,
  applySurgicalEditInDb,
  getProjectFile,
  isRunCancelled,
  listProjectFiles,
  loadAllProjectFiles,
  recordTokenUsage,
  upsertProjectFile,
} from "./workspace-store";

export const DB_WORKSPACE_TOOLS: ToolDefinition[] = [
  {
    name: "list_files",
    description: "List all files in the project workspace with roles and byte sizes.",
    inputSchema: { type: "object", properties: {}, required: [] },
  },
  {
    name: "read_file",
    description: "Read a file from the project workspace with 1-based line numbers.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative path inside workspace." },
        startLine: { type: "number", description: "Optional 1-based start line." },
        endLine: { type: "number", description: "Optional 1-based end line (inclusive)." },
      },
      required: ["path"],
    },
  },
  {
    name: "edit_file",
    description: "Apply a unique surgical search-and-replace edit to an existing file.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative file path." },
        oldText: { type: "string", description: "Exact existing snippet to replace (must match uniquely)." },
        newText: { type: "string", description: "Replacement snippet." },
      },
      required: ["path", "oldText", "newText"],
    },
  },
  {
    name: "write_file",
    description: "Create a new file or replace an entire file when strictly necessary.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative file path." },
        content: { type: "string", description: "Full file contents." },
      },
      required: ["path", "content"],
    },
  },
  {
    name: "run_security_scan",
    description: "Run the deterministic OWASP static security scanner across all workspace code files.",
    inputSchema: { type: "object", properties: {}, required: [] },
  },
  {
    name: "run_quality_gates",
    description:
      "Run deterministic static quality checks (stub/TODO detector, relative import & manifest validator, env var completeness, and FR-* requirement traceability).",
    inputSchema: { type: "object", properties: {}, required: [] },
  },
];

const MAX_TOOL_RESULT_CHARS = 24_000;
const MAX_HISTORY_CHARS = 48_000;
const MAX_READ_CHARS = 22_000;
const READ_ONLY_TOOLS = new Set(["list_files", "read_file", "run_security_scan", "run_quality_gates"]);

export function boundToolResultContent(content: string, maxChars: number = MAX_TOOL_RESULT_CHARS): string {
  if (!content || content.length <= maxChars) return content;
  const head = Math.floor(maxChars * 0.7);
  const tail = maxChars - head - 80;
  return `${content.slice(0, head)}\n\n...[truncated ${content.length - head - tail} chars]...\n\n${content.slice(-tail)}`;
}

export function compactMessageHistory(
  messages: AgentToolTurnMessage[],
  maxTotalChars: number = MAX_HISTORY_CHARS
): void {
  // Never mutate earlier turns when preserved signed thinking/reasoning items exist.
  if (
    messages.some(
      (m) =>
        (m.rawAnthropicContent && m.rawAnthropicContent.length > 0) ||
        (m.rawOpenAiOutput && m.rawOpenAiOutput.length > 0) ||
        (m.rawGeminiParts && m.rawGeminiParts.length > 0)
    )
  ) {
    return;
  }

  const estimateSize = () =>
    messages.reduce((sum, m) => {
      let len = m.text?.length || 0;
      if (m.toolResults) {
        for (const tr of m.toolResults) len += tr.content.length;
      }
      return sum + len;
    }, 0);

  if (estimateSize() <= maxTotalChars) return;

  const preserveFrom = Math.max(1, messages.length - 4);
  for (let i = 1; i < preserveFrom && estimateSize() > maxTotalChars; i++) {
    const msg = messages[i];
    if (msg.role === "tool" && msg.toolResults) {
      msg.toolResults = msg.toolResults.map((tr) =>
        tr.content.length > 600
          ? {
              ...tr,
              content: `${tr.content.slice(0, 400)}\n...[compacted earlier ${tr.name} output (${tr.content.length} chars)]`,
            }
          : tr
      );
    }
  }
}

async function executeWorkspaceTool(
  projectId: string,
  agentName: string,
  toolName: string,
  input: Record<string, unknown>,
  language: string = "typescript"
): Promise<{ content: string; isError: boolean; modifiedFile?: string }> {
  if (toolName === "list_files") {
    const files = await listProjectFiles(projectId);
    if (files.length === 0) return { content: "(workspace is empty)", isError: false };
    return {
      content: files.map((f) => `${f.path} [${f.role}] (${f.sizeBytes} bytes)`).join("\n"),
      isError: false,
    };
  }

  if (toolName === "read_file") {
    const filePath = String(input.path || "").trim();
    const record = await getProjectFile(projectId, filePath);
    if (!record) return { content: `Error: File '${filePath}' not found.`, isError: true };
    const lines = record.content.split(/\r?\n/);
    const start = Math.max(1, Number(input.startLine) || 1);
    const end = Math.min(lines.length, Number(input.endLine) || Math.min(lines.length, start + 399));
    let slice = lines
      .slice(start - 1, end)
      .map((line, idx) => `${start + idx}: ${line}`)
      .join("\n");
    if (slice.length > MAX_READ_CHARS) {
      slice = slice.slice(0, MAX_READ_CHARS) + "\n...[truncated; pass startLine/endLine to read remaining lines]";
    }
    return {
      content: `File: ${record.path} (lines ${start}-${end} of ${lines.length})\n${slice}`,
      isError: false,
    };
  }

  if (toolName === "edit_file") {
    const res = await applySurgicalEditInDb({
      projectId,
      filePath: String(input.path || ""),
      oldText: String(input.oldText || ""),
      newText: String(input.newText || ""),
      agent: agentName,
    });
    return { content: res.content, isError: !res.ok, modifiedFile: res.modifiedFile };
  }

  if (toolName === "write_file") {
    const filePath = String(input.path || "").trim();
    const content = typeof input.content === "string" ? input.content : "";
    try {
      const saved = await upsertProjectFile({
        projectId,
        filePath,
        content,
        agent: agentName,
        reason: "Agent write_file",
      });
      return {
        content: `Wrote ${saved.sizeBytes} bytes to '${saved.path}'.`,
        isError: false,
        modifiedFile: saved.path,
      };
    } catch (err) {
      return {
        content: `Error: ${err instanceof Error ? err.message : String(err)}`,
        isError: true,
      };
    }
  }

  if (toolName === "run_security_scan") {
    const files = await loadAllProjectFiles(projectId);
    const findings = runStaticSecurityScan(files);
    if (findings.length === 0) {
      return { content: "Static OWASP security scan PASSED: 0 findings.", isError: false };
    }
    const report = findings
      .map((f) => `[${f.severity.toUpperCase()}] ${f.file}:${f.line} (${f.rule}) - ${f.message}`)
      .join("\n");
    return {
      content: `Static OWASP security scan found ${findings.length} issue(s):\n${report}`,
      isError: true,
    };
  }

  if (toolName === "run_quality_gates") {
    const files = await loadAllProjectFiles(projectId);
    const report = runAllQualityGates(files, language);
    if (report.findings.length === 0) {
      return {
        content: `All static quality gates PASSED (0 stubs, 0 import/manifest issues, 0 undocumented env vars, PRD coverage ${report.traceability.coveragePct}%).`,
        isError: false,
      };
    }
    const lines = report.findings.map(
      (f) => `[${f.category.toUpperCase()}/${f.severity.toUpperCase()}] ${f.file}${f.line ? `:${f.line}` : ""} - ${f.message}`
    );
    return {
      content: `Static quality gates found ${report.findings.length} issue(s) (PRD coverage ${report.traceability.coveragePct}%):\n${lines.join("\n")}`,
      isError: report.status === "fail",
    };
  }

  return { content: `Error: Unknown tool '${toolName}'.`, isError: true };
}

export interface AgentLoopResult {
  summary: string;
  modifiedFiles: string[];
  turnsUsed: number;
  usedFallback: boolean;
}

export async function runDbAgentLoop(params: {
  projectId: string;
  agentName: string;
  language?: string;
  systemPrompt: string;
  cacheablePrefix?: string;
  initialPrompt: string;
  providerConfig: ProviderConfig;
  tier?: ModelTier;
  modelOverride?: string;
  temperature?: number;
  maxTurns?: number;
}): Promise<AgentLoopResult> {
  const {
    projectId,
    agentName,
    language = "typescript",
    systemPrompt,
    cacheablePrefix,
    initialPrompt,
    providerConfig,
    tier = "coding",
    modelOverride,
    temperature = 0.15,
    maxTurns = 8,
  } = params;

  const modifiedFiles = new Set<string>();
  const messages: AgentToolTurnMessage[] = [{ role: "user", text: initialPrompt }];
  let finalSummary = "";
  let turnsUsed = 0;

  try {
    for (let turn = 1; turn <= maxTurns; turn++) {
      if (await isRunCancelled(projectId)) {
        throw new Error("RUN_CANCELLED");
      }
      turnsUsed = turn;
      compactMessageHistory(messages);

      const response = await callLlmWithTools({
        config: providerConfig,
        systemPrompt,
        cacheablePrefix,
        messages,
        tools: DB_WORKSPACE_TOOLS,
        tier,
        modelOverride,
        temperature,
        maxTokens: 16384,
      });

      if (response.inputTokens > 0 || response.outputTokens > 0) {
        await recordTokenUsage(
          projectId,
          response.providerUsed,
          response.inputTokens,
          response.outputTokens,
          response.modelUsed,
          response.cacheReadTokens
        );
      }

      messages.push({
        role: "assistant",
        text: response.text,
        toolCalls: response.toolCalls,
        rawAnthropicContent: response.rawAnthropicContent,
        rawOpenAiOutput: response.rawOpenAiOutput,
        rawGeminiParts: response.rawGeminiParts,
      });

      if (!response.toolCalls || response.toolCalls.length === 0) {
        finalSummary = response.text || "Completed workspace verification and edits.";
        break;
      }

      const allReadOnly =
        response.toolCalls.length > 1 && response.toolCalls.every((tc) => READ_ONLY_TOOLS.has(tc.name));

      const toolResults: Array<{ toolCallId: string; name: string; content: string; isError?: boolean }> = [];

      if (allReadOnly) {
        await appendRunLogs(
          projectId,
          response.toolCalls.map((tc) => ({
            agent: agentName,
            message: `[Tool ${turn}/${maxTurns}] ${tc.name}(${String(tc.input?.path || "")})`,
            type: "info" as const,
          }))
        );
        const parallelResults = await Promise.all(
          response.toolCalls.map(async (tc) => {
            const execRes = await executeWorkspaceTool(projectId, agentName, tc.name, tc.input, language);
            return {
              toolCallId: tc.id,
              name: tc.name,
              content: boundToolResultContent(execRes.content),
              isError: execRes.isError,
            };
          })
        );
        toolResults.push(...parallelResults);
      } else {
        for (const tc of response.toolCalls) {
          if (await isRunCancelled(projectId)) throw new Error("RUN_CANCELLED");
          const hint = String(tc.input?.path || "");
          await appendRunLog(projectId, agentName, `[Tool ${turn}/${maxTurns}] ${tc.name}(${hint})`, "info");
          const execRes = await executeWorkspaceTool(projectId, agentName, tc.name, tc.input, language);
          if (execRes.modifiedFile) modifiedFiles.add(execRes.modifiedFile);
          toolResults.push({
            toolCallId: tc.id,
            name: tc.name,
            content: boundToolResultContent(execRes.content),
            isError: execRes.isError,
          });
        }
      }

      messages.push({ role: "tool", toolResults });
    }

    return {
      summary: finalSummary || `Completed ${turnsUsed} tool turns; modified ${modifiedFiles.size} file(s).`,
      modifiedFiles: Array.from(modifiedFiles),
      turnsUsed,
      usedFallback: false,
    };
  } catch (err) {
    if (err instanceof Error && err.message === "RUN_CANCELLED") throw err;

    // Fallback to structured JSON surgical patches
    await appendRunLog(
      projectId,
      agentName,
      `Tool-calling unavailable (${err instanceof Error ? err.message.slice(0, 350) : "error"}). Falling back to JSON surgical patch mode.`,
      "warning"
    );

    const files = await loadAllProjectFiles(projectId);
    const contextSnippet = files
      .filter((f) => !f.path.startsWith("docs/"))
      .slice(0, 12)
      .map((f) => `=== ${f.path} ===\n${f.content.slice(0, 3000)}`)
      .join("\n\n");

    const patchRes = await callLlmText({
      config: providerConfig,
      systemPrompt,
      userPrompt: `${initialPrompt}\n\nWORKSPACE SNAPSHOT:\n${contextSnippet}\n\nReturn ONLY valid JSON:\n{\n  "summary": "Brief description",\n  "edits": [{ "path": "file.ext", "oldText": "exact snippet", "newText": "replacement" }]\n}`,
      tier,
      modelOverride,
      temperature: 0.15,
    });

    await recordTokenUsage(
      projectId,
      patchRes.providerUsed,
      patchRes.inputTokens,
      patchRes.outputTokens,
      patchRes.modelUsed,
      patchRes.cacheReadTokens
    );

    try {
      const parsed = JSON.parse(extractJsonBlock(patchRes.text));
      const edits = Array.isArray(parsed?.edits) ? parsed.edits : [];
      for (const edit of edits) {
        if (
          edit &&
          typeof edit.path === "string" &&
          typeof edit.oldText === "string" &&
          typeof edit.newText === "string"
        ) {
          const res = await applySurgicalEditInDb({
            projectId,
            filePath: edit.path,
            oldText: edit.oldText,
            newText: edit.newText,
            agent: agentName,
          });
          if (res.modifiedFile) modifiedFiles.add(res.modifiedFile);
        }
      }
      return {
        summary: String(parsed?.summary || `Applied ${modifiedFiles.size} surgical patch(es).`),
        modifiedFiles: Array.from(modifiedFiles),
        turnsUsed: 1,
        usedFallback: true,
      };
    } catch {
      return {
        summary: patchRes.text.slice(0, 300) || "Fallback surgical patch returned no structured edits.",
        modifiedFiles: Array.from(modifiedFiles),
        turnsUsed: 1,
        usedFallback: true,
      };
    }
  }
}
