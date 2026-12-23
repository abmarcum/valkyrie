import { prisma } from "@/lib/db";
import { loadSettings } from "@/lib/settings";
import { retrieveKnowledgeContext } from "@/lib/knowledge";
import {
  buildPersonaSystemPrompt,
  formatEnterpriseSpecification,
  getPersona,
  loadPersonaOverridesMap,
  selectPersonaForFileRole,
  type EnterpriseArchitectureInput,
} from "@/lib/personas";
import {
  buildContractPrompt,
  buildDependencyContext,
  buildDeterministicScaffolds,
  buildTopologicalWaves,
  extractPublicSignatures,
  parseArchitectureContract,
  getScopeMaxFiles,
  stripCodeFences,
  type ArchitectureContract,
  type ContractFileSpec,
} from "@/lib/codegen/contracts";
import { callLlmText, type ProviderConfig } from "@/lib/codegen/llm";
import {
  buildVerificationScorecard,
  runStaticSecurityScan,
} from "@/lib/codegen/security-scan";
import {
  auditEnvVars,
  runAllQualityGates,
} from "@/lib/codegen/quality-gates";
import {
  appendRunLog,
  checkProjectBudget,
  isRunCancelled,
  loadAllProjectFiles,
  loadProjectFilesByPaths,
  recordBatchTokenUsage,
  recordTokenUsage,
  upsertProjectFile,
} from "@/lib/codegen/workspace-store";
import {
  buildDeterministicDependabotYml,
  buildDeterministicEnvExample,
  isClearlyHeadlessBackend,
} from "@/lib/codegen/deterministic-generators";
import { runDbAgentLoop } from "@/lib/codegen/agent-loop";
import { runSandboxVerification } from "@/lib/delivery/sandbox";
import { pushFilesAndCreatePr } from "@/lib/delivery/github-api";
import { isValidFilePath, normalizeVirtualPath } from "@/lib/codegen/path-safety";

async function getRuntimeContext(modelOverrideJson?: string | null): Promise<{
  config: ProviderConfig;
  sandboxEnabled: boolean;
  githubToken: string;
  orgPlaybook: string;
  overrides: Awaited<ReturnType<typeof loadPersonaOverridesMap>>;
}> {
  const [settings, overrides] = await Promise.all([loadSettings(), loadPersonaOverridesMap()]);
  let provider = settings.selectedProvider;
  let model = settings.selectedModel;

  if (modelOverrideJson) {
    try {
      const parsed = JSON.parse(modelOverrideJson) as { provider?: string; model?: string };
      if (parsed.provider === "anthropic" || parsed.provider === "google" || parsed.provider === "openai") {
        provider = parsed.provider;
      }
      if (typeof parsed.model === "string" && parsed.model.trim()) {
        model = parsed.model.trim();
      }
    } catch {
      // ignore invalid override
    }
  }

  const isPinnedBenchmark = Boolean(modelOverrideJson);

  return {
    config: {
      provider,
      model,
      reasoningModel: settings.reasoningModel,
      fastModel: settings.fastModel,
      disableTierRouting: isPinnedBenchmark,
      anthropicApiKey: settings.anthropicApiKey,
      googleApiKey: settings.googleApiKey,
      openaiApiKey: settings.openaiApiKey,
      // Never fail over to another provider on a pinned A/B benchmark arm
      fallbackProviders: isPinnedBenchmark ? [] : settings.fallbackProviders,
    },
    sandboxEnabled: settings.sandboxEnabled,
    githubToken: settings.githubToken,
    orgPlaybook: settings.orgPlaybook,
    overrides,
  };
}

function parseMultiFileMarkdown(raw: string): Array<{ path: string; content: string }> {
  const results: Array<{ path: string; content: string }> = [];
  const sections = raw.split(/^##\s+([^\n]+)$/gm);
  for (let i = 1; i < sections.length; i += 2) {
    const rawHeader = (sections[i] || "").trim();
    const body = (sections[i + 1] || "").trim();
    const cleanedPath = normalizeVirtualPath(rawHeader.replace(/^File:\s*/i, ""));
    if (!isValidFilePath(cleanedPath) || !body) continue;
    results.push({ path: cleanedPath, content: stripCodeFences(body) });
  }
  return results;
}

function parseEaInput(raw: string | null | undefined): EnterpriseArchitectureInput | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as EnterpriseArchitectureInput;
  } catch {
    return null;
  }
}

export async function markRunStatusStep(
  projectId: string,
  status: string,
  agent: string,
  message: string,
  type: "info" | "success" | "warning" | "error" = "info"
): Promise<void> {
  "use step";
  await appendRunLog(projectId, agent, message, type, status);
}

async function buildProjectFullBrief(project: {
  id: string;
  tenantId: string;
  name: string;
  inputMode: string;
  description: string;
  programmingLanguage: string;
  deployTarget: string;
  dbPlatform: string;
  projectScope: string;
  architectureInputJson: string | null;
}) {
  const eaInput = parseEaInput(project.architectureInputJson);
  const brief = formatEnterpriseSpecification({
    projectName: project.name,
    inputMode: project.inputMode,
    description: project.description,
    language: project.programmingLanguage,
    cloud: project.deployTarget,
    dbPlatform: project.dbPlatform,
    projectScope: project.projectScope,
    architectureInput: eaInput,
  });
  const kb = await retrieveKnowledgeContext(project.tenantId, brief, 3);
  const fullBrief = kb.formattedContext ? `${brief}\n\n${kb.formattedContext}` : brief;
  return { eaInput, fullBrief, kbMatches: kb.matches };
}

/**
 * Stage 1a: Enterprise ADR (EA mode) & Traceable Product Requirements Document (docs/prd.md)
 */
export async function runPlanningPrdStep(
  projectId: string,
  forceRestart: boolean = false
): Promise<{
  ok: boolean;
  autopilot: boolean;
  budgetExceeded?: boolean;
  cancelled?: boolean;
}> {
  "use step";

  if (await isRunCancelled(projectId)) {
    return { ok: false, autopilot: false, cancelled: true };
  }

  const project = await prisma.project.findUnique({ where: { id: projectId } });
  if (!project) throw new Error(`Project '${projectId}' not found.`);

  const budget = await checkProjectBudget(projectId);
  if (!budget.allowed) {
    await appendRunLog(projectId, "Budget Guard", budget.reason || "Budget exceeded", "warning", "BUDGET_EXCEEDED");
    return { ok: false, autopilot: project.autopilot, budgetExceeded: true };
  }

  const existingFiles = forceRestart
    ? []
    : await loadProjectFilesByPaths(projectId, ["docs/prd.md"]);
  const existingPrd = existingFiles.find((f) => f.path === "docs/prd.md")?.content;
  if (!forceRestart && existingPrd && existingPrd.trim().length > 100) {
    await appendRunLog(projectId, "Product Manager", "Reusing saved docs/prd.md from checkpoint.", "info", "PLANNING");
    return { ok: true, autopilot: project.autopilot };
  }

  const isEaMode = project.inputMode === "enterprise_architecture";
  const { fullBrief, kbMatches } = await buildProjectFullBrief(project);
  const { config, orgPlaybook, overrides } = await getRuntimeContext(project.modelOverrideJson);

  if (kbMatches.length > 0) {
    await appendRunLog(
      projectId,
      "Knowledge Base",
      `Injected ${kbMatches.length} Golden Template / Knowledge doc(s): ${kbMatches.map((m) => m.title).join(", ")}.`,
      "info"
    );
  }

  let adrText = "";
  const eaPersona = buildPersonaSystemPrompt("enterprise_architect", {
    override: overrides.get("enterprise_architect"),
    orgPlaybook,
  });
  if (isEaMode && eaPersona.enabled) {
    await appendRunLog(
      projectId,
      "Enterprise Architect",
      "Normalizing Enterprise Architecture constraints, bounded contexts, and regulatory ADRs...",
      "info",
      "PLANNING"
    );
    const adrRes = await callLlmText({
      config,
      systemPrompt: eaPersona.systemPrompt,
      userPrompt: `${fullBrief}\n\nGenerate docs/adr/0001-enterprise-architecture.md with numbered architectural invariants (INV-001..).`,
      temperature: eaPersona.temperature,
      tier: eaPersona.tier,
      modelOverride: eaPersona.modelOverride,
    });
    adrText = adrRes.text.trim();
    await recordTokenUsage(projectId, adrRes.providerUsed, adrRes.inputTokens, adrRes.outputTokens, adrRes.modelUsed, adrRes.cacheReadTokens);
    await upsertProjectFile({
      projectId,
      filePath: "docs/adr/0001-enterprise-architecture.md",
      content: adrText + "\n",
      agent: "Enterprise Architect",
      reason: "Enterprise Architecture Decision Record",
      role: "docs",
    });
    await appendRunLog(projectId, "Enterprise Architect", "Published docs/adr/0001-enterprise-architecture.md.", "success");
  }

  await appendRunLog(
    projectId,
    "Product Manager",
    "Drafting traceable Product Requirements Document (FR-*/NFR-*/SEC-*)...",
    "info",
    "PLANNING"
  );

  const pmPersona = buildPersonaSystemPrompt("product_manager", {
    override: overrides.get("product_manager"),
    orgPlaybook,
    upgradeReasoning: isEaMode,
  });
  const prdRes = await callLlmText({
    config,
    systemPrompt: pmPersona.systemPrompt,
    userPrompt: `${fullBrief}${adrText ? `\n\n## Enterprise ADR Invariants\n${adrText.slice(0, 6000)}` : ""}\n\nGenerate docs/prd.md.`,
    temperature: pmPersona.temperature,
    tier: pmPersona.tier,
    modelOverride: pmPersona.modelOverride,
  });
  await recordTokenUsage(projectId, prdRes.providerUsed, prdRes.inputTokens, prdRes.outputTokens, prdRes.modelUsed, prdRes.cacheReadTokens);
  await upsertProjectFile({
    projectId,
    filePath: "docs/prd.md",
    content: prdRes.text.trim() + "\n",
    agent: "Product Manager",
    reason: "Initial traceable PRD specification",
    role: "docs",
  });
  await appendRunLog(projectId, "Product Manager", "Completed docs/prd.md.", "success");

  return { ok: true, autopilot: project.autopilot };
}

/**
 * Stage 1b: Parallel Architecture, OpenAPI 3.1, Data Schema, UI/UX, Threat Model, AsyncAPI & AI Eval Specs
 */
export async function runPlanningSpecsStep(
  projectId: string,
  forceRestart: boolean = false
): Promise<{
  ok: boolean;
  autopilot: boolean;
  budgetExceeded?: boolean;
  cancelled?: boolean;
}> {
  "use step";

  if (await isRunCancelled(projectId)) {
    return { ok: false, autopilot: false, cancelled: true };
  }

  const project = await prisma.project.findUnique({ where: { id: projectId } });
  if (!project) throw new Error(`Project '${projectId}' not found.`);

  const budget = await checkProjectBudget(projectId);
  if (!budget.allowed) {
    await appendRunLog(projectId, "Budget Guard", budget.reason || "Budget exceeded", "warning", "BUDGET_EXCEEDED");
    return { ok: false, autopilot: project.autopilot, budgetExceeded: true };
  }

  const existingFiles = await loadProjectFilesByPaths(projectId, [
    "docs/prd.md",
    "docs/adr/0001-enterprise-architecture.md",
    "docs/architecture.md",
  ]);
  const existingArch = existingFiles.find((f) => f.path === "docs/architecture.md")?.content;
  if (!forceRestart && existingArch && existingArch.trim().length > 100) {
    await appendRunLog(projectId, "Software Architect", "Reusing saved architecture & contract specs from checkpoint.", "info");
    return { ok: true, autopilot: project.autopilot };
  }

  const prdText = existingFiles.find((f) => f.path === "docs/prd.md")?.content || "";
  const adrText = existingFiles.find((f) => f.path === "docs/adr/0001-enterprise-architecture.md")?.content || "";
  const isEaMode = project.inputMode === "enterprise_architecture";
  const { eaInput, fullBrief } = await buildProjectFullBrief(project);
  const hasCompliance = Boolean(eaInput?.complianceFrameworks && eaInput.complianceFrameworks.length > 0);
  const { config, orgPlaybook, overrides } = await getRuntimeContext(project.modelOverrideJson);

  await appendRunLog(
    projectId,
    "Software Architect",
    "Synthesizing Architecture, OpenAPI 3.1 Contract, Data Schema, UI/UX Spec, and Security Threat Model in parallel...",
    "info",
    "PLANNING"
  );

  const archPersona = buildPersonaSystemPrompt("software_architect", {
    override: overrides.get("software_architect"),
    orgPlaybook,
  });
  const apiPersona = buildPersonaSystemPrompt("api_designer", {
    override: overrides.get("api_designer"),
    orgPlaybook,
    upgradeReasoning: isEaMode,
  });
  const dataPersona = buildPersonaSystemPrompt("data_architect", {
    override: overrides.get("data_architect"),
    orgPlaybook,
    upgradeReasoning: isEaMode,
  });
  const uiPersona = buildPersonaSystemPrompt("ui_ux_designer", {
    override: overrides.get("ui_ux_designer"),
    orgPlaybook,
  });
  const secPersona = buildPersonaSystemPrompt("security_engineer", {
    override: overrides.get("security_engineer"),
    orgPlaybook,
    upgradeReasoning: isEaMode || hasCompliance,
  });
  const eventPersona = buildPersonaSystemPrompt("event_integration_architect", {
    override: overrides.get("event_integration_architect"),
    orgPlaybook,
  });
  const aiPersona = buildPersonaSystemPrompt("ai_systems_engineer", {
    override: overrides.get("ai_systems_engineer"),
    orgPlaybook,
  });

  const needsEvents =
    eventPersona.enabled &&
    (eaInput?.architectureStyle === "event_driven" ||
      eaInput?.architectureStyle === "microservices" ||
      /\b(webhook|kafka|rabbitmq|pubsub|event[- ]driven|message queue|outbox|asyncapi)\b/i.test(fullBrief));

  const needsAi =
    aiPersona.enabled &&
    /\b(llm|rag|vector|pgvector|embedding|ai agent|generative ai|machine learning|openai|anthropic|gemini)\b/i.test(
      fullBrief
    );

  const sharedContext = [
    fullBrief,
    adrText ? `\n## Enterprise ADR\n${adrText.slice(0, 5000)}` : "",
    `\n## Approved PRD\n${prdText.slice(0, 12_000)}`,
  ]
    .filter(Boolean)
    .join("\n");

  const skipUiCall = isClearlyHeadlessBackend(fullBrief);

  const [archRes, apiRes, dataRes, uiRes, secRes, eventRes, aiRes] = await Promise.all([
    callLlmText({
      config,
      systemPrompt: archPersona.systemPrompt,
      cacheablePrefix: sharedContext,
      userPrompt: `Produce docs/architecture.md for this ${project.programmingLanguage} (${project.workspaceTopology}) enterprise application targeting ${project.deployTarget} and ${project.dbPlatform}.`,
      temperature: archPersona.temperature,
      tier: archPersona.tier,
      modelOverride: archPersona.modelOverride,
    }),
    apiPersona.enabled
      ? callLlmText({
          config,
          systemPrompt: apiPersona.systemPrompt,
          cacheablePrefix: sharedContext,
          userPrompt: `Produce canonical OpenAPI 3.1 YAML (docs/openapi.yaml) for '${project.name}'.`,
          temperature: apiPersona.temperature,
          tier: apiPersona.tier,
          modelOverride: apiPersona.modelOverride,
        })
      : Promise.resolve(null),
    callLlmText({
      config,
      systemPrompt: dataPersona.systemPrompt,
      cacheablePrefix: sharedContext,
      userPrompt: `Produce docs/database.md for database platform '${project.dbPlatform}'.`,
      temperature: dataPersona.temperature,
      tier: dataPersona.tier,
      modelOverride: dataPersona.modelOverride,
    }),
    skipUiCall
      ? Promise.resolve(null)
      : callLlmText({
          config,
          systemPrompt: uiPersona.systemPrompt,
          cacheablePrefix: sharedContext,
          userPrompt: "Assess UI requirements and produce docs/ui_ux.md (or '[NO_UI_REQUIRED]').",
          temperature: uiPersona.temperature,
          tier: uiPersona.tier,
          modelOverride: uiPersona.modelOverride,
        }),
    callLlmText({
      config,
      systemPrompt: secPersona.systemPrompt,
      cacheablePrefix: sharedContext,
      userPrompt: "Produce docs/security_threat_model.md with STRIDE threats, RBAC/Auth controls, and OWASP guardrails.",
      temperature: secPersona.temperature,
      tier: secPersona.tier,
      modelOverride: secPersona.modelOverride,
    }),
    needsEvents
      ? callLlmText({
          config,
          systemPrompt: eventPersona.systemPrompt,
          cacheablePrefix: sharedContext,
          userPrompt: `Produce canonical AsyncAPI 3.0 YAML (docs/asyncapi.yaml) for '${project.name}'.`,
          temperature: eventPersona.temperature,
          tier: eventPersona.tier,
          modelOverride: eventPersona.modelOverride,
        })
      : Promise.resolve(null),
    needsAi
      ? callLlmText({
          config,
          systemPrompt: aiPersona.systemPrompt,
          cacheablePrefix: sharedContext,
          userPrompt: `Produce the AI/LLM architecture and golden eval suite separated by '## <path>' headers:\n## docs/ai_architecture.md\n## evals/cases.json`,
          temperature: aiPersona.temperature,
          tier: aiPersona.tier,
          modelOverride: aiPersona.modelOverride,
        })
      : Promise.resolve(null),
  ]);

  const tokenBatch = [archRes, apiRes, dataRes, uiRes, secRes, eventRes, aiRes]
    .filter((r): r is NonNullable<typeof r> => Boolean(r))
    .map((r) => ({
      provider: r.providerUsed,
      model: r.modelUsed,
      promptTokens: r.inputTokens,
      completionTokens: r.outputTokens,
      cacheReadTokens: r.cacheReadTokens,
    }));
  await recordBatchTokenUsage(projectId, tokenBatch);

  const openApiClean = apiRes ? stripCodeFences(apiRes.text) : "";
  const asyncApiClean = eventRes ? stripCodeFences(eventRes.text) : "";
  const aiFiles = aiRes ? parseMultiFileMarkdown(aiRes.text) : [];

  await Promise.all([
    upsertProjectFile({ projectId, filePath: "docs/architecture.md", content: archRes.text.trim() + "\n", agent: "Software Architect", reason: "Initial system architecture", role: "docs" }),
    ...(openApiClean
      ? [
          upsertProjectFile({
            projectId,
            filePath: "docs/openapi.yaml",
            content: openApiClean,
            agent: "API Contract Designer",
            reason: "Canonical OpenAPI 3.1 contract",
            role: "docs",
          }),
        ]
      : []),
    ...(asyncApiClean
      ? [
          upsertProjectFile({
            projectId,
            filePath: "docs/asyncapi.yaml",
            content: asyncApiClean,
            agent: "Event & Integration Architect",
            reason: "AsyncAPI 3.0 event contract",
            role: "docs",
          }),
        ]
      : []),
    ...aiFiles.map((f) =>
      upsertProjectFile({
        projectId,
        filePath: f.path,
        content: f.content,
        agent: "AI / LLM Systems Engineer",
        reason: "AI architecture & eval dataset",
        role: f.path.endsWith(".json") ? "test" : "docs",
      })
    ),
    upsertProjectFile({ projectId, filePath: "docs/database.md", content: dataRes.text.trim() + "\n", agent: "Data Architect", reason: "Initial data architecture", role: "docs" }),
    upsertProjectFile({
      projectId,
      filePath: "docs/ui_ux.md",
      content: uiRes
        ? uiRes.text.trim() + "\n"
        : "[NO_UI_REQUIRED] Headless backend service detected; no graphical user interface required.\n",
      agent: "UI/UX Designer",
      reason: "Initial UI/UX spec",
      role: "docs",
    }),
    upsertProjectFile({ projectId, filePath: "docs/security_threat_model.md", content: secRes.text.trim() + "\n", agent: "Security Engineer", reason: "Initial threat model", role: "docs" }),
  ]);

  await appendRunLog(projectId, "Software Architect", "Completed architecture, OpenAPI, database, UI/UX, and security specs.", "success");
  return { ok: true, autopilot: project.autopilot };
}

/**
 * Stage 1c: Machine-Readable Contract & Dependency DAG (docs/contract.json)
 */
export async function runPlanningContractStep(projectId: string): Promise<{
  ok: boolean;
  autopilot: boolean;
  budgetExceeded?: boolean;
  cancelled?: boolean;
  waveCount: number;
  fileCount: number;
}> {
  "use step";

  if (await isRunCancelled(projectId)) {
    return { ok: false, autopilot: false, cancelled: true, waveCount: 0, fileCount: 0 };
  }

  const project = await prisma.project.findUnique({ where: { id: projectId } });
  if (!project) throw new Error(`Project '${projectId}' not found.`);

  const budget = await checkProjectBudget(projectId);
  if (!budget.allowed) {
    await appendRunLog(projectId, "Budget Guard", budget.reason || "Budget exceeded", "warning", "BUDGET_EXCEEDED");
    return { ok: false, autopilot: project.autopilot, budgetExceeded: true, waveCount: 0, fileCount: 0 };
  }

  const files = await loadProjectFilesByPaths(projectId, [
    "docs/prd.md",
    "docs/architecture.md",
    "docs/openapi.yaml",
    "docs/asyncapi.yaml",
    "docs/database.md",
    "docs/ui_ux.md",
    "docs/security_threat_model.md",
  ]);
  const { config, orgPlaybook, overrides } = await getRuntimeContext(project.modelOverrideJson);
  const archPersona = buildPersonaSystemPrompt("software_architect", {
    override: overrides.get("software_architect"),
    orgPlaybook,
  });

  await appendRunLog(projectId, "Software Architect", "Building Contract-First Dependency DAG with FR-* traceability (docs/contract.json)...", "info", "PLANNING");
  const { maxFiles, instruction } = getScopeMaxFiles(project.projectScope);
  const contractPrompt = buildContractPrompt({
    language: project.programmingLanguage,
    projectName: project.name,
    scopeInstruction: instruction,
    workspaceTopology: project.workspaceTopology,
    prd: files.find((f) => f.path === "docs/prd.md")?.content || "",
    architecture: files.find((f) => f.path === "docs/architecture.md")?.content || "",
    openapi: files.find((f) => f.path === "docs/openapi.yaml")?.content || undefined,
    asyncapi: files.find((f) => f.path === "docs/asyncapi.yaml")?.content || undefined,
    database: files.find((f) => f.path === "docs/database.md")?.content || "",
    ui: files.find((f) => f.path === "docs/ui_ux.md")?.content || "",
    security: files.find((f) => f.path === "docs/security_threat_model.md")?.content || "",
  });

  const contractRes = await callLlmText({
    config,
    systemPrompt: archPersona.systemPrompt,
    userPrompt: contractPrompt,
    temperature: 0.08,
    tier: "reasoning",
    modelOverride: archPersona.modelOverride,
  });
  await recordTokenUsage(projectId, contractRes.providerUsed, contractRes.inputTokens, contractRes.outputTokens, contractRes.modelUsed, contractRes.cacheReadTokens);

  const contract = parseArchitectureContract(
    contractRes.text,
    project.programmingLanguage,
    project.name,
    maxFiles
  );
  const waves = buildTopologicalWaves(contract.files);

  await upsertProjectFile({
    projectId,
    filePath: "docs/contract.json",
    content: JSON.stringify(contract, null, 2) + "\n",
    agent: "Software Architect",
    reason: "Machine-readable module contract & DAG",
    role: "docs",
  });

  const nextStatus = project.autopilot ? "GENERATING" : "AWAITING_APPROVAL";

  await prisma.agentRun.update({
    where: { projectId },
    data: {
      contractJson: JSON.stringify({
        moduleName: contract.moduleName,
        sharedContracts: contract.sharedContracts,
        waves: waves.map((w) =>
          w.map((f) => ({
            path: f.path,
            description: f.description,
            role: f.role,
            dependsOn: f.dependsOn,
            exports: f.exports,
            satisfies: f.satisfies || [],
          }))
        ),
      }),
      checkpointJson: JSON.stringify({
        phase: nextStatus,
        completedWaves: [],
        completedFiles: [],
        updatedAt: new Date().toISOString(),
      }),
    },
  });

  await appendRunLog(
    projectId,
    "System",
    project.autopilot
      ? `Planning complete (${contract.files.length} modules, ${waves.length} waves). Autopilot enabled — proceeding directly to synthesis.`
      : `Planning complete: ${contract.files.length} modules organized into ${waves.length} dependency wave(s). Paused for human review and approval.`,
    "success",
    nextStatus
  );

  return {
    ok: true,
    autopilot: project.autopilot,
    waveCount: waves.length,
    fileCount: contract.files.length,
  };
}

/**
 * Stage 2a: Prepare deterministic scaffolds & load latest contract.
 */
export async function prepareScaffoldsStep(projectId: string): Promise<{
  waves: ContractFileSpec[][];
  moduleName: string;
  sharedContracts: string;
}> {
  "use step";

  const project = await prisma.project.findUnique({ where: { id: projectId } });
  if (!project) throw new Error(`Project '${projectId}' not found.`);

  const existingFiles = await loadAllProjectFiles(projectId);
  const existingPaths = new Set(existingFiles.map((f) => f.path));

  const scaffolds = buildDeterministicScaffolds(project.programmingLanguage, existingPaths);
  await Promise.all(
    scaffolds.map((s) =>
      upsertProjectFile({
        projectId,
        filePath: s.path,
        content: s.content,
        agent: "System",
        reason: "Deterministic baseline scaffold",
        role: s.role,
      })
    )
  );

  const contractFile = existingFiles.find((f) => f.path === "docs/contract.json");
  const { maxFiles } = getScopeMaxFiles(project.projectScope);
  const contract: ArchitectureContract = parseArchitectureContract(
    contractFile?.content || "",
    project.programmingLanguage,
    project.name,
    maxFiles
  );
  const waves = buildTopologicalWaves(contract.files);

  await appendRunLog(
    projectId,
    "Developer Agent",
    `Starting role-specialized Contract-First DAG synthesis across ${waves.length} topological wave(s)...`,
    "info",
    "GENERATING"
  );

  return {
    waves,
    moduleName: contract.moduleName,
    sharedContracts: contract.sharedContracts,
  };
}

/**
 * Stage 2b: Synthesize a single topological wave using role-specialized personas & language guardrails.
 */
export async function synthesizeWaveStep(params: {
  projectId: string;
  waveIndex: number;
  totalWaves: number;
  waveFiles: ContractFileSpec[];
  moduleName: string;
  sharedContracts: string;
}): Promise<{ ok: boolean; budgetExceeded?: boolean; cancelled?: boolean; generatedPaths: string[] }> {
  "use step";

  const { projectId, waveIndex, totalWaves, waveFiles, moduleName, sharedContracts } = params;
  if (await isRunCancelled(projectId)) {
    return { ok: false, cancelled: true, generatedPaths: [] };
  }

  const budget = await checkProjectBudget(projectId);
  if (!budget.allowed) {
    await appendRunLog(projectId, "Budget Guard", budget.reason || "Budget cap reached.", "warning", "BUDGET_EXCEEDED");
    return { ok: false, budgetExceeded: true, generatedPaths: [] };
  }

  const project = await prisma.project.findUnique({ where: { id: projectId } });
  if (!project) throw new Error(`Project '${projectId}' not found.`);

  const allFiles = await loadAllProjectFiles(projectId);
  const fileMap = new Map(allFiles.map((f) => [f.path, f.content]));

  const prd = fileMap.get("docs/prd.md") || "";
  const arch = fileMap.get("docs/architecture.md") || "";
  const openApi = fileMap.get("docs/openapi.yaml") || "";
  const dbDoc = fileMap.get("docs/database.md") || "";
  const uiDoc = fileMap.get("docs/ui_ux.md") || "";
  const secDoc = fileMap.get("docs/security_threat_model.md") || "";

  const cacheablePrefix = [
    `# Project: ${project.name} (${project.programmingLanguage} / ${project.deployTarget} / ${project.dbPlatform})`,
    `Module Name: ${moduleName}`,
    sharedContracts ? `\n## Shared Architecture Contracts\n${sharedContracts}` : "",
    openApi ? `\n## Canonical OpenAPI 3.1 Contract\n${openApi.slice(0, 4500)}` : "",
    prd ? `\n## PRD Summary\n${prd.slice(0, 4000)}` : "",
    arch ? `\n## Architecture Summary\n${arch.slice(0, 4500)}` : "",
    dbDoc ? `\n## Database Schema\n${dbDoc.slice(0, 3500)}` : "",
    uiDoc && !uiDoc.includes("[NO_UI_REQUIRED]") ? `\n## UI/UX Spec\n${uiDoc.slice(0, 2500)}` : "",
    secDoc ? `\n## Security Controls\n${secDoc.slice(0, 2500)}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const { config, orgPlaybook, overrides } = await getRuntimeContext(project.modelOverrideJson);

  await appendRunLog(
    projectId,
    "Developer Agent",
    `Wave ${waveIndex + 1}/${totalWaves}: synthesizing ${waveFiles.map((f) => `${f.path} [${f.role}]`).join(", ")}`,
    "info"
  );

  const generatedPaths: string[] = [];

  for (let i = 0; i < waveFiles.length; i += 5) {
    const batch = waveFiles.slice(i, i + 5);
    const results = await Promise.all(
      batch.map(async (spec) => {
        const specialistId = selectPersonaForFileRole(spec.role);
        const specialistMeta = getPersona(specialistId);
        const personaCfg = buildPersonaSystemPrompt(specialistId, {
          language: project.programmingLanguage,
          override: overrides.get(specialistId),
          orgPlaybook,
        });

        const depContext = buildDependencyContext(spec, fileMap, 14_000);
        const satisfiesNote =
          spec.satisfies && spec.satisfies.length > 0
            ? `PRD Requirements Satisfied: ${spec.satisfies.join(", ")} (reference these IDs in concise doc/test comments)`
            : "";

        const prompt = [
          `Synthesize the complete, production-ready source code for file: \`${spec.path}\``,
          `Role: ${spec.role}`,
          `Responsibility: ${spec.description}`,
          satisfiesNote,
          spec.exports.length > 0 ? `Required Exported Symbols: ${spec.exports.join(", ")}` : "",
          depContext ? `\n## Upstream Dependencies & Signatures\n${depContext}` : "",
          "\nSTRICT RULES:",
          "- Match every upstream import path, type, struct field, OpenAPI route, and function signature verbatim.",
          "- Zero '// TODO' stubs, placeholders, or omitted code.",
          "- Parameterize all SQL queries; never hardcode secrets or disable TLS verification.",
          "- Output ONLY the raw file contents (no markdown prose).",
        ]
          .filter(Boolean)
          .join("\n");

        const res = await callLlmText({
          config,
          systemPrompt: personaCfg.systemPrompt,
          cacheablePrefix,
          userPrompt: prompt,
          temperature: personaCfg.temperature,
          tier: personaCfg.tier,
          modelOverride: personaCfg.modelOverride,
        });

        const cleanContent = stripCodeFences(res.text);
        await upsertProjectFile({
          projectId,
          filePath: spec.path,
          content: cleanContent,
          agent: specialistMeta.name,
          reason: `Wave ${waveIndex + 1} (${spec.role}) synthesis`,
          role: spec.role,
        });
        return {
          path: spec.path,
          provider: res.providerUsed,
          model: res.modelUsed,
          promptTokens: res.inputTokens,
          completionTokens: res.outputTokens,
          cacheReadTokens: res.cacheReadTokens,
        };
      })
    );

    await recordBatchTokenUsage(
      projectId,
      results.map((r) => ({
        provider: r.provider,
        model: r.model,
        promptTokens: r.promptTokens,
        completionTokens: r.completionTokens,
        cacheReadTokens: r.cacheReadTokens,
      }))
    );

    for (const r of results) {
      generatedPaths.push(r.path);
    }
  }

  // Persist wave checkpoint + instant zero-cost wave sanity check
  const run = await prisma.agentRun.findUnique({ where: { projectId }, select: { checkpointJson: true } });
  let completedWaves: number[] = [];
  let completedFiles: string[] = [];
  if (run?.checkpointJson) {
    try {
      const cp = JSON.parse(run.checkpointJson);
      if (Array.isArray(cp.completedWaves)) completedWaves = cp.completedWaves;
      if (Array.isArray(cp.completedFiles)) completedFiles = cp.completedFiles;
    } catch {
      // ignore
    }
  }
  completedWaves = Array.from(new Set([...completedWaves, waveIndex]));
  completedFiles = Array.from(new Set([...completedFiles, ...generatedPaths]));

  await prisma.agentRun.update({
    where: { projectId },
    data: {
      checkpointJson: JSON.stringify({
        phase: "GENERATING",
        completedWaves,
        completedFiles,
        updatedAt: new Date().toISOString(),
      }),
    },
  });

  await appendRunLog(
    projectId,
    "Developer Agent",
    `Wave ${waveIndex + 1}/${totalWaves} completed (${generatedPaths.length} file(s) persisted).`,
    "success"
  );

  return { ok: true, generatedPaths };
}

/**
 * Stage 3: Principal Code Reviewer (Static Quality Gates + Surgical Fixes) & Compliance Auditor
 */
export async function runCodeReviewAndComplianceStep(projectId: string): Promise<{
  qualityStatus: "pass" | "warn" | "fail";
  complianceGenerated: boolean;
}> {
  "use step";

  const project = await prisma.project.findUnique({ where: { id: projectId } });
  if (!project) throw new Error(`Project '${projectId}' not found.`);

  const { config, orgPlaybook, overrides } = await getRuntimeContext(project.modelOverrideJson);
  const reviewerCfg = buildPersonaSystemPrompt("code_reviewer", {
    language: project.programmingLanguage,
    override: overrides.get("code_reviewer"),
    orgPlaybook,
  });

  await appendRunLog(
    projectId,
    "Principal Code Reviewer",
    "Running zero-cost static quality gates (stubs, relative imports, manifest deps, env vars, FR-* traceability)...",
    "info",
    "REVIEWING"
  );

  let files = await loadAllProjectFiles(projectId);

  // Zero-token deterministic .env.example sync BEFORE quality gates so env issues never burn reviewer LLM turns
  const preEnvAudit = auditEnvVars(files);
  if (preEnvAudit.undocumentedVars.length > 0 || !files.some((f) => f.path === ".env.example")) {
    const existingEnv = files.find((f) => f.path === ".env.example")?.content;
    const synced = buildDeterministicEnvExample(preEnvAudit.detectedVars, existingEnv);
    if (synced.addedVars.length > 0) {
      await upsertProjectFile({
        projectId,
        filePath: ".env.example",
        content: synced.content,
        agent: "Principal Code Reviewer",
        reason: `Auto-documented ${synced.addedVars.length} detected env var(s)`,
        role: "config",
      });
      files = await loadAllProjectFiles(projectId);
    }
  }

  let quality = runAllQualityGates(files, project.programmingLanguage);

  if (reviewerCfg.enabled && (quality.findings.length > 0 || quality.traceability.missingIds.length > 0)) {
    const budget = await checkProjectBudget(projectId);
    if (budget.allowed) {
      const findingLines = quality.findings
        .slice(0, 25)
        .map((f) => `[${f.category.toUpperCase()}/${f.severity.toUpperCase()}] ${f.file}${f.line ? `:${f.line}` : ""} - ${f.message}`)
        .join("\n");
      const missingNote =
        quality.traceability.missingIds.length > 0
          ? `\nPRD requirement IDs with missing references: ${quality.traceability.missingIds.join(", ")}`
          : "";

      // Pre-inject up to 4 offending files directly into the prompt to eliminate list_files/read_file round-trips
      const targetFilePaths = Array.from(
        new Set(quality.findings.map((f) => f.file).filter((fp) => fp && fp !== ".env.example"))
      ).slice(0, 4);
      const preloadedContext = targetFilePaths
        .map((fp) => {
          const match = files.find((f) => f.path === fp);
          return match ? `=== ${match.path} ===\n${match.content.slice(0, 6000)}` : "";
        })
        .filter(Boolean)
        .join("\n\n");

      await appendRunLog(
        projectId,
        "Principal Code Reviewer",
        `Found ${quality.findings.length} static quality finding(s) (PRD coverage ${quality.traceability.coveragePct}%). Launching surgical review loop...`,
        "warning"
      );

      await runDbAgentLoop({
        projectId,
        agentName: "Principal Code Reviewer",
        language: project.programmingLanguage,
        systemPrompt: reviewerCfg.systemPrompt,
        initialPrompt: `Resolve all static quality findings below using edit_file (only call read_file if a file is not already shown below), then verify with run_quality_gates:\n\n${findingLines || "(No static findings; address missing PRD traceability)"}${missingNote}${preloadedContext ? `\n\n## Pre-Loaded Target Files\n${preloadedContext}` : ""}`,
        providerConfig: config,
        tier: reviewerCfg.tier,
        modelOverride: reviewerCfg.modelOverride,
        temperature: reviewerCfg.temperature,
        maxTurns: 5,
      });

      files = await loadAllProjectFiles(projectId);
      quality = runAllQualityGates(files, project.programmingLanguage);
    }
  }

  await appendRunLog(
    projectId,
    "Principal Code Reviewer",
    `Code review complete: ${quality.stubCount} stub(s), ${quality.importIssueCount} import issue(s), ${quality.manifestIssueCount} manifest issue(s), PRD traceability ${quality.traceability.coveragePct}%.`,
    quality.status === "pass" ? "success" : "warning"
  );

  // Compliance Auditor (auto-activated when regulatory frameworks are configured)
  const eaInput = parseEaInput(project.architectureInputJson);
  const frameworks = eaInput?.complianceFrameworks || [];
  let complianceGenerated = false;
  const compCfg = buildPersonaSystemPrompt("compliance_auditor", {
    override: overrides.get("compliance_auditor"),
    orgPlaybook,
  });

  if (frameworks.length > 0 && compCfg.enabled) {
    await appendRunLog(
      projectId,
      "Compliance Auditor",
      `Generating regulatory compliance evidence matrix for ${frameworks.join(", ")}...`,
      "info"
    );

    const codeSignatures = files
      .filter((f) => !f.path.startsWith("docs/"))
      .slice(0, 20)
      .map((f) => `### ${f.path}\n${extractPublicSignatures(f.path, f.content).slice(0, 800)}`)
      .join("\n\n");

    const compRes = await callLlmText({
      config,
      systemPrompt: compCfg.systemPrompt,
      userPrompt: `Audit '${project.name}' (${project.programmingLanguage}) for compliance frameworks: ${frameworks.join(", ")}.\n\nSecurity Threat Model:\n${(files.find((f) => f.path === "docs/security_threat_model.md")?.content || "").slice(0, 3500)}\n\nGenerated Code Signatures:\n${codeSignatures.slice(0, 12_000)}\n\nProduce docs/compliance_evidence.md.`,
      temperature: compCfg.temperature,
      tier: compCfg.tier,
      modelOverride: compCfg.modelOverride,
    });
    await recordTokenUsage(projectId, compRes.providerUsed, compRes.inputTokens, compRes.outputTokens, compRes.modelUsed, compRes.cacheReadTokens);
    await upsertProjectFile({
      projectId,
      filePath: "docs/compliance_evidence.md",
      content: compRes.text.trim() + "\n",
      agent: "Compliance Auditor",
      reason: `Compliance evidence (${frameworks.join(", ")})`,
      role: "docs",
    });
    complianceGenerated = true;
    await appendRunLog(projectId, "Compliance Auditor", "Published docs/compliance_evidence.md.", "success");
  }

  // Parallel Conditional Specialists: Supply-Chain SBOM, Red-Team Pentester, and Accessibility/i18n
  const supplyCfg = buildPersonaSystemPrompt("supply_chain_auditor", {
    override: overrides.get("supply_chain_auditor"),
    orgPlaybook,
  });
  const redTeamCfg = buildPersonaSystemPrompt("red_team_pentester", {
    language: project.programmingLanguage,
    override: overrides.get("red_team_pentester"),
    orgPlaybook,
  });
  const a11yCfg = buildPersonaSystemPrompt("a11y_i18n_specialist", {
    override: overrides.get("a11y_i18n_specialist"),
    orgPlaybook,
  });

  const uiDoc = files.find((f) => f.path === "docs/ui_ux.md")?.content || "";
  const hasUi = Boolean(uiDoc && !uiDoc.includes("[NO_UI_REQUIRED]"));
  const manifests = files
    .filter((f) => f.role === "config")
    .map((f) => `### ${f.path}\n${f.content.slice(0, 2000)}`)
    .join("\n\n");
  const handlersContext = files
    .filter((f) => f.role === "handler" || f.role === "service")
    .slice(0, 8)
    .map((f) => `### ${f.path}\n${extractPublicSignatures(f.path, f.content).slice(0, 1200)}`)
    .join("\n\n");

  const redTeamExt =
    project.programmingLanguage === "go"
      ? "tests/security/red_team_security_test.go"
      : project.programmingLanguage === "python"
        ? "tests/security/test_red_team_security.py"
        : project.programmingLanguage === "java"
          ? "src/test/java/com/valkyrie/RedTeamSecurityTests.java"
          : "tests/security/red_team_security.test.ts";

  const isFullEnterprise =
    project.projectScope !== "small" ||
    project.inputMode === "enterprise_architecture" ||
    frameworks.length > 0;

  // Always generate deterministic .github/dependabot.yml at zero LLM token cost
  if (supplyCfg.enabled) {
    await upsertProjectFile({
      projectId,
      filePath: ".github/dependabot.yml",
      content: buildDeterministicDependabotYml(project.programmingLanguage),
      agent: "Supply-Chain & SBOM Auditor",
      reason: "Automated dependency update schedule",
      role: "infra",
    });
  }

  const reviewBudget = await checkProjectBudget(projectId);
  if (reviewBudget.allowed) {
    const [supplyRes, redTeamRes, a11yRes] = await Promise.all([
      supplyCfg.enabled && isFullEnterprise
        ? callLlmText({
            config,
            systemPrompt: supplyCfg.systemPrompt,
            userPrompt: `Audit dependency manifests for '${project.name}' (${project.programmingLanguage}) and output:\n## docs/sbom_policy.md\n\nManifests:\n${manifests.slice(0, 6000)}`,
            temperature: supplyCfg.temperature,
            tier: supplyCfg.tier,
            modelOverride: supplyCfg.modelOverride,
          })
        : Promise.resolve(null),
      redTeamCfg.enabled && isFullEnterprise
        ? callLlmText({
            config,
            systemPrompt: redTeamCfg.systemPrompt,
            userPrompt: `Write adversarial security regression tests in '${redTeamExt}' for '${project.name}' (${project.programmingLanguage}) testing IDOR, forged JWT, RBAC bypass, and SQLi/XSS rejection.\n\nHandlers & Services:\n${handlersContext.slice(0, 8000)}`,
            temperature: redTeamCfg.temperature,
            tier: redTeamCfg.tier,
            modelOverride: redTeamCfg.modelOverride,
          })
        : Promise.resolve(null),
      a11yCfg.enabled && hasUi
        ? callLlmText({
            config,
            systemPrompt: a11yCfg.systemPrompt,
            userPrompt: `Review UI spec and produce:\n## locales/en.json\n## docs/accessibility_i18n.md\n\nUI Spec:\n${uiDoc.slice(0, 4000)}`,
            temperature: a11yCfg.temperature,
            tier: a11yCfg.tier,
            modelOverride: a11yCfg.modelOverride,
          })
        : Promise.resolve(null),
    ]);

    await recordBatchTokenUsage(
      projectId,
      [supplyRes, redTeamRes, a11yRes]
        .filter((r): r is NonNullable<typeof r> => Boolean(r))
        .map((r) => ({
          provider: r.providerUsed,
          model: r.modelUsed,
          promptTokens: r.inputTokens,
          completionTokens: r.outputTokens,
          cacheReadTokens: r.cacheReadTokens,
        }))
    );

    const supplyFiles = supplyRes ? parseMultiFileMarkdown(supplyRes.text) : [];
    const a11yFiles = a11yRes ? parseMultiFileMarkdown(a11yRes.text) : [];

    await Promise.all([
      ...supplyFiles.map((f) =>
        upsertProjectFile({
          projectId,
          filePath: f.path,
          content: f.content,
          agent: "Supply-Chain & SBOM Auditor",
          reason: "Dependabot & SBOM supply-chain policy",
          role: f.path.endsWith(".md") ? "docs" : "infra",
        })
      ),
      ...(redTeamRes
        ? [
            upsertProjectFile({
              projectId,
              filePath: redTeamExt,
              content: stripCodeFences(redTeamRes.text),
              agent: "Red-Team Penetration Tester",
              reason: "Adversarial security regression test suite",
              role: "test",
            }),
          ]
        : []),
      ...a11yFiles.map((f) =>
        upsertProjectFile({
          projectId,
          filePath: f.path,
          content: f.content,
          agent: "Accessibility & i18n Specialist",
          reason: "WCAG 2.2 AA audit & en.json locale bundle",
          role: f.path.endsWith(".json") ? "ui" : "docs",
        })
      ),
    ]);

    await appendRunLog(
      projectId,
      "Red-Team & Supply-Chain",
      `Generated Dependabot/SBOM policy${redTeamRes ? `, Red-Team tests (${redTeamExt})` : ""}${a11yRes ? ", and WCAG/i18n bundle" : ""}.`,
      "success"
    );
  }

  return { qualityStatus: quality.status, complianceGenerated };
}

/**
 * Stage 4: Deterministic OWASP Security Scan & Surgical Self-Healing (AUDITING)
 */
export async function runSecurityAuditStep(projectId: string): Promise<{
  highCount: number;
  mediumCount: number;
}> {
  "use step";

  const project = await prisma.project.findUnique({ where: { id: projectId } });
  const language = project?.programmingLanguage || "typescript";

  await appendRunLog(projectId, "Security Architect", "Running deterministic OWASP static security scan...", "info", "AUDITING");

  let files = await loadAllProjectFiles(projectId);
  let findings = runStaticSecurityScan(files);

  if (findings.length > 0) {
    const summary = findings
      .map((f) => `[${f.severity.toUpperCase()}] ${f.file}:${f.line} (${f.rule}) - ${f.message}`)
      .join("\n");

    await appendRunLog(
      projectId,
      "Security Architect",
      `Detected ${findings.length} static security finding(s). Launching surgical remediation loop...`,
      "warning"
    );

    const { config, orgPlaybook, overrides } = await getRuntimeContext(project?.modelOverrideJson);
    const secArch = buildPersonaSystemPrompt("security_architect", {
      language,
      override: overrides.get("security_architect"),
      orgPlaybook,
    });

    const secTargetPaths = Array.from(new Set(findings.map((f) => f.file))).slice(0, 4);
    const secPreloaded = secTargetPaths
      .map((fp) => {
        const match = files.find((f) => f.path === fp);
        return match ? `=== ${match.path} ===\n${match.content.slice(0, 6000)}` : "";
      })
      .filter(Boolean)
      .join("\n\n");

    await runDbAgentLoop({
      projectId,
      agentName: "Security Architect",
      language,
      systemPrompt: secArch.systemPrompt,
      initialPrompt: `Remediate all of the following OWASP static security findings using edit_file (only call read_file if a file is not shown below), then call run_security_scan to confirm zero findings remain:\n\n${summary}${secPreloaded ? `\n\n## Pre-Loaded Target Files\n${secPreloaded}` : ""}`,
      providerConfig: config,
      tier: secArch.tier,
      modelOverride: secArch.modelOverride,
      temperature: secArch.temperature,
      maxTurns: 5,
    });

    files = await loadAllProjectFiles(projectId);
    findings = runStaticSecurityScan(files);
  }

  const highCount = findings.filter((f) => f.severity === "high").length;
  const mediumCount = findings.filter((f) => f.severity === "medium").length;

  await appendRunLog(
    projectId,
    "Security Architect",
    findings.length === 0
      ? "OWASP static security audit passed with 0 findings."
      : `Post-remediation OWASP scan: ${highCount} high, ${mediumCount} medium finding(s).`,
    highCount === 0 ? "success" : "warning"
  );

  return { highCount, mediumCount };
}

/**
 * Stage 5: Verification Scorecard & Optional Vercel Sandbox Build/Test Execution (VERIFYING)
 */
export async function runVerificationStep(projectId: string): Promise<{
  executed: boolean;
  buildPassed: boolean;
  testsPassed: boolean;
}> {
  "use step";

  const project = await prisma.project.findUnique({ where: { id: projectId } });
  if (!project) throw new Error(`Project '${projectId}' not found.`);

  const { config, sandboxEnabled, orgPlaybook, overrides } = await getRuntimeContext(project.modelOverrideJson);

  await appendRunLog(
    projectId,
    "QA Engineer",
    sandboxEnabled
      ? "Spinning up isolated Vercel Sandbox microVM for live build & test verification..."
      : "Computing OWASP + deterministic quality scorecard (enable Vercel Sandbox in /admin for live microVM build/test execution)...",
    "info",
    "VERIFYING"
  );

  let files = await loadAllProjectFiles(projectId);
  let sandboxRes = await runSandboxVerification({
    language: project.programmingLanguage,
    files,
    enabled: sandboxEnabled,
  });

  const qaPersona = buildPersonaSystemPrompt("qa_engineer", {
    language: project.programmingLanguage,
    override: overrides.get("qa_engineer"),
    orgPlaybook,
  });

  // Allow up to 2 surgical repair passes (e.g., pass 1 fixes build/type errors, pass 2 fixes test or HTTP startup failures)
  const MAX_QA_REPAIR_PASSES = 2;
  for (let pass = 1; pass <= MAX_QA_REPAIR_PASSES; pass++) {
    const allChecksGreen =
      sandboxRes.buildPassed && sandboxRes.testsPassed && sandboxRes.smokeStatus !== "fail";
    if (!sandboxRes.executed || allChecksGreen || sandboxRes.errors.length === 0) {
      break;
    }
    const budget = await checkProjectBudget(projectId);
    if (!budget.allowed) {
      await appendRunLog(projectId, "Budget Guard", budget.reason || "Budget cap reached during QA repair.", "warning");
      break;
    }

    const errorText = sandboxRes.errors.join("\n\n");
    const failedPhaseLabel = !sandboxRes.buildPassed
      ? "build"
      : !sandboxRes.testsPassed
        ? "tests"
        : "HTTP smoke startup";
    await appendRunLog(
      projectId,
      "QA Engineer",
      `Sandbox verification failed (${failedPhaseLabel}, pass ${pass}/${MAX_QA_REPAIR_PASSES}): ${errorText.slice(0, 450)}`,
      "warning"
    );

    // Pre-load files referenced in compiler/test error output so QA can edit on Turn 1 instead of spending turns calling read_file
    const referencedFiles = files
      .filter((f) => errorText.includes(f.path) || (f.path.includes("/") && errorText.includes(f.path.split("/").pop() || "")))
      .slice(0, 4);
    const preloadedQaContext = referencedFiles
      .map((f) => {
        const numbered = f.content
          .split(/\r?\n/)
          .slice(0, 350)
          .map((line, idx) => `${idx + 1}: ${line}`)
          .join("\n");
        return `=== ${f.path} ===\n${numbered.slice(0, 12_000)}`;
      })
      .join("\n\n");

    await runDbAgentLoop({
      projectId,
      agentName: "QA Engineer",
      language: project.programmingLanguage,
      systemPrompt: qaPersona.systemPrompt,
      initialPrompt: `The ${project.programmingLanguage} project failed automated verification in Sandbox (${failedPhaseLabel}, repair pass ${pass}/${MAX_QA_REPAIR_PASSES}).\n\nErrors:\n${errorText.slice(0, 6000)}\n\nLogs:\n${sandboxRes.logs.join("\n").slice(0, 3000)}${preloadedQaContext ? `\n\n## Pre-Loaded Error Files (with 1-based line numbers)\n${preloadedQaContext}` : ""}\n\nApply all required fixes via edit_file (or write_file for major rewrites) immediately without redundantly re-reading files already shown above. Do not delete legitimate tests.`,
      providerConfig: config,
      tier: qaPersona.tier,
      modelOverride: qaPersona.modelOverride,
      temperature: qaPersona.temperature,
      maxTurns: 8,
    });

    files = await loadAllProjectFiles(projectId);
    sandboxRes = await runSandboxVerification({
      language: project.programmingLanguage,
      files,
      enabled: sandboxEnabled,
    });
  }

  const errorPreview =
    sandboxRes.errors.length > 0 ? ` — ${sandboxRes.errors[0].replace(/\s+/g, " ").slice(0, 180)}` : "";

  const scorecard = buildVerificationScorecard(files, {
    language: project.programmingLanguage,
    buildStatus: !sandboxRes.executed ? "pending" : sandboxRes.buildPassed ? "pass" : "fail",
    buildSummary:
      sandboxRes.executed && !sandboxRes.buildPassed
        ? `${sandboxRes.buildSummary}${errorPreview}`
        : sandboxRes.buildSummary,
    testStatus: !sandboxRes.executed ? "pending" : sandboxRes.testsPassed ? "pass" : "fail",
    testSummary:
      sandboxRes.executed && sandboxRes.buildPassed && !sandboxRes.testsPassed
        ? `${sandboxRes.testSummary}${errorPreview}`
        : sandboxRes.testSummary,
    smokeStatus: sandboxRes.smokeStatus,
    smokeSummary: sandboxRes.smokeSummary,
    smokeEndpoint: sandboxRes.smokeEndpoint,
    smokeStatusCode: sandboxRes.smokeStatusCode,
  });

  await prisma.agentRun.update({
    where: { projectId },
    data: { verificationJson: JSON.stringify(scorecard) },
  });

  await appendRunLog(
    projectId,
    "QA Engineer",
    sandboxRes.executed
      ? `Sandbox verification complete: Build=${scorecard.build.status.toUpperCase()}, Tests=${scorecard.tests.status.toUpperCase()}, Smoke=${(scorecard.smoke?.status || "skipped").toUpperCase()}.`
      : "Static OWASP & quality verification scorecard updated.",
    scorecard.overallStatus === "fail" ? "warning" : "success"
  );

  return {
    executed: sandboxRes.executed,
    buildPassed: sandboxRes.buildPassed,
    testsPassed: sandboxRes.testsPassed,
  };
}

/**
 * Stage 6: Code-Aware SRE IaC, Observability/FinOps, and Grounded Technical Docs (DOCUMENTING -> ACTIVE)
 */
export async function generateSreAndDocsStep(projectId: string): Promise<void> {
  "use step";

  const project = await prisma.project.findUnique({ where: { id: projectId } });
  if (!project) throw new Error(`Project '${projectId}' not found.`);

  await appendRunLog(
    projectId,
    "Site Reliability Engineer",
    `Synthesizing code-grounded Docker, K8s, Terraform (${project.deployTarget}), CI, SLO Alerts, FinOps report, README, and .env.example...`,
    "info",
    "DOCUMENTING"
  );

  const files = await loadAllProjectFiles(projectId);
  const fileListSummary = files.map((f) => `- ${f.path} (${f.role})`).join("\n");
  const prd = files.find((f) => f.path === "docs/prd.md")?.content.slice(0, 2800) || "";
  const arch = files.find((f) => f.path === "docs/architecture.md")?.content.slice(0, 3000) || "";
  const openApi = files.find((f) => f.path === "docs/openapi.yaml")?.content.slice(0, 4000) || "";

  // Extract real manifests, handler signatures, and detected env vars so SRE & Docs match actual code!
  const manifestAndHandlerContext = files
    .filter((f) => f.role === "config" || f.role === "handler")
    .slice(0, 10)
    .map((f) => `### ${f.path}\n${extractPublicSignatures(f.path, f.content).slice(0, 1500)}`)
    .join("\n\n");

  const envAudit = auditEnvVars(files);
  const envListText =
    envAudit.detectedVars.length > 0
      ? envAudit.detectedVars.join(", ")
      : "PORT, DATABASE_URL, JWT_SECRET";

  const { config, orgPlaybook, overrides } = await getRuntimeContext(project.modelOverrideJson);
  const srePersona = buildPersonaSystemPrompt("sre", {
    override: overrides.get("sre"),
    orgPlaybook,
  });
  const obsPersona = buildPersonaSystemPrompt("observability_finops", {
    override: overrides.get("observability_finops"),
    orgPlaybook,
  });
  const writerPersona = buildPersonaSystemPrompt("tech_writer", {
    override: overrides.get("tech_writer"),
    orgPlaybook,
  });
  const perfPersona = buildPersonaSystemPrompt("performance_engineer", {
    override: overrides.get("performance_engineer"),
    orgPlaybook,
  });
  const migPersona = buildPersonaSystemPrompt("migration_engineer", {
    override: overrides.get("migration_engineer"),
    orgPlaybook,
  });
  const runbookPersona = buildPersonaSystemPrompt("incident_runbook_author", {
    override: overrides.get("incident_runbook_author"),
    orgPlaybook,
  });

  const dbDocText = files.find((f) => f.path === "docs/database.md")?.content || "";
  const eaInput = parseEaInput(project.architectureInputJson);
  const isFullDelivery =
    project.projectScope !== "small" ||
    project.inputMode === "enterprise_architecture" ||
    Boolean(eaInput?.complianceFrameworks && eaInput.complianceFrameworks.length > 0);
  const needsMigrations =
    migPersona.enabled && project.dbPlatform !== "none" && !dbDocText.includes("[NO_DATABASE_REQUIRED]");
  const needsPerf = perfPersona.enabled && project.projectScope !== "small";

  // Ensure deterministic .env.example is always up to date at $0 token cost
  const syncedEnv = buildDeterministicEnvExample(
    envAudit.detectedVars,
    files.find((f) => f.path === ".env.example")?.content
  );
  await upsertProjectFile({
    projectId,
    filePath: ".env.example",
    content: syncedEnv.content,
    agent: "Technical Writer",
    reason: "Deterministic environment variable template",
    role: "config",
  });

  // Share one cacheablePrefix across all delivery personas for 90% prompt-cache read hits
  const sharedDeliveryPrefix = [
    `# Project: ${project.name} (${project.programmingLanguage}, cloud: ${project.deployTarget}, db: ${project.dbPlatform}, scope: ${project.projectScope})`,
    `## Workspace Files\n${fileListSummary}`,
    `## Detected Environment Variables\n${envListText}`,
    prd ? `## PRD Excerpt\n${prd}` : "",
    arch ? `## Architecture Excerpt\n${arch}` : "",
    openApi ? `## OpenAPI 3.1 Contract\n${openApi}` : "",
    manifestAndHandlerContext ? `## Real Manifests & Handler Signatures\n${manifestAndHandlerContext.slice(0, 8000)}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  const [sreRes, obsRes, docsRes, perfRes, migRes, runbookRes] = await Promise.all([
    callLlmText({
      config,
      systemPrompt: srePersona.systemPrompt,
      cacheablePrefix: sharedDeliveryPrefix,
      userPrompt: `Generate complete Infrastructure as Code and CI manifests for '${project.name}'.

Output EXACTLY these 6 files separated by '## <path>' headers:
## Dockerfile
## docker-compose.yml
## deploy/k8s/deployment.yaml
## deploy/k8s/service.yaml
## deploy/terraform/main.tf
## .github/workflows/ci.yml`,
      temperature: srePersona.temperature,
      tier: srePersona.tier,
      modelOverride: srePersona.modelOverride,
    }),
    obsPersona.enabled && isFullDelivery
      ? callLlmText({
          config,
          systemPrompt: obsPersona.systemPrompt,
          cacheablePrefix: sharedDeliveryPrefix,
          userPrompt: `Generate SLO alerting rules and an itemized Cloud FinOps estimate for '${project.name}'.

Output EXACTLY these 2 files separated by '## <path>' headers:
## deploy/observability/alerts.yml
## docs/finops.md`,
          temperature: obsPersona.temperature,
          tier: obsPersona.tier,
          modelOverride: obsPersona.modelOverride,
        })
      : Promise.resolve(null),
    callLlmText({
      config,
      systemPrompt: writerPersona.systemPrompt,
      cacheablePrefix: sharedDeliveryPrefix,
      userPrompt: `Generate accurate, code-grounded documentation for '${project.name}' covering all detected environment variables (${envListText}).

Output EXACTLY these 2 files separated by '## <path>' headers:
## README.md
## docs/api.md`,
      temperature: writerPersona.temperature,
      tier: writerPersona.tier,
      modelOverride: writerPersona.modelOverride,
    }),
    needsPerf
      ? callLlmText({
          config,
          systemPrompt: perfPersona.systemPrompt,
          cacheablePrefix: sharedDeliveryPrefix,
          userPrompt: `Generate k6 load tests and performance tuning notes for '${project.name}'.

Output:
## tests/load/k6-smoke.js
## docs/performance_plan.md`,
          temperature: perfPersona.temperature,
          tier: perfPersona.tier,
          modelOverride: perfPersona.modelOverride,
        })
      : Promise.resolve(null),
    needsMigrations
      ? callLlmText({
          config,
          systemPrompt: migPersona.systemPrompt,
          cacheablePrefix: sharedDeliveryPrefix,
          userPrompt: `Generate zero-downtime up/down SQL migrations and rollout guide for '${project.name}' (${project.dbPlatform}) matching docs/database.md:\n${dbDocText.slice(0, 4500)}\n\nOutput:\n## migrations/0001_init.up.sql\n## migrations/0001_init.down.sql\n## docs/migration_plan.md`,
          temperature: migPersona.temperature,
          tier: migPersona.tier,
          modelOverride: migPersona.modelOverride,
        })
      : Promise.resolve(null),
    runbookPersona.enabled && isFullDelivery
      ? callLlmText({
          config,
          systemPrompt: runbookPersona.systemPrompt,
          cacheablePrefix: sharedDeliveryPrefix,
          userPrompt: `Generate an operational incident response runbook (docs/runbooks/incident-response.md) for '${project.name}' covering rollback, DB recovery, secret rotation, and alert triage.`,
          temperature: runbookPersona.temperature,
          tier: runbookPersona.tier,
          modelOverride: runbookPersona.modelOverride,
        })
      : Promise.resolve(null),
  ]);

  await recordBatchTokenUsage(
    projectId,
    [sreRes, obsRes, docsRes, perfRes, migRes, runbookRes]
      .filter((r): r is NonNullable<typeof r> => Boolean(r))
      .map((r) => ({
        provider: r.providerUsed,
        model: r.modelUsed,
        promptTokens: r.inputTokens,
        completionTokens: r.outputTokens,
        cacheReadTokens: r.cacheReadTokens,
      }))
  );

  const sreFiles = parseMultiFileMarkdown(sreRes.text);
  const obsFiles = obsRes ? parseMultiFileMarkdown(obsRes.text) : [];
  const docFiles = parseMultiFileMarkdown(docsRes.text);
  const perfFiles = perfRes ? parseMultiFileMarkdown(perfRes.text) : [];
  const migFiles = migRes ? parseMultiFileMarkdown(migRes.text) : [];

  await Promise.all([
    ...sreFiles.map((f) =>
      upsertProjectFile({
        projectId,
        filePath: f.path,
        content: f.content,
        agent: "Site Reliability Engineer",
        reason: "Code-grounded SRE IaC & CI synthesis",
        role: "infra",
      })
    ),
    ...obsFiles.map((f) =>
      upsertProjectFile({
        projectId,
        filePath: f.path,
        content: f.content,
        agent: "Observability & FinOps Architect",
        reason: "SLO alerts & FinOps estimate",
        role: f.path.endsWith(".md") ? "docs" : "infra",
      })
    ),
    ...docFiles.map((f) =>
      upsertProjectFile({
        projectId,
        filePath: f.path,
        content: f.content,
        agent: "Technical Writer",
        reason: "Code-grounded documentation & .env.example",
        role: f.path === ".env.example" ? "config" : "docs",
      })
    ),
    ...perfFiles.map((f) =>
      upsertProjectFile({
        projectId,
        filePath: f.path,
        content: f.content,
        agent: "Performance & Load Engineer",
        reason: "k6 load test & performance plan",
        role: f.path.endsWith(".md") ? "docs" : "test",
      })
    ),
    ...migFiles.map((f) =>
      upsertProjectFile({
        projectId,
        filePath: f.path,
        content: f.content,
        agent: "Data Migration Specialist",
        reason: "Expand/contract SQL migrations",
        role: f.path.endsWith(".md") ? "docs" : "schema",
      })
    ),
    ...(runbookRes
      ? [
          upsertProjectFile({
            projectId,
            filePath: "docs/runbooks/incident-response.md",
            content: runbookRes.text.trim() + "\n",
            agent: "Incident Response & Runbook Author",
            reason: "Operational incident response runbook",
            role: "docs",
          }),
        ]
      : []),
  ]);

  // Refresh final verification scorecard (now with .env.example & complete files!)
  const updatedFiles = await loadAllProjectFiles(projectId);
  const run = await prisma.agentRun.findUnique({ where: { projectId }, select: { verificationJson: true } });
  let prevBuild: { status: "pass" | "fail" | "pending"; summary: string } | undefined;
  let prevTests: { status: "pass" | "fail" | "pending"; summary: string } | undefined;
  if (run?.verificationJson) {
    try {
      const prev = JSON.parse(run.verificationJson);
      prevBuild = prev.build;
      prevTests = prev.tests;
    } catch {
      // ignore
    }
  }

  const finalScorecard = buildVerificationScorecard(updatedFiles, {
    language: project.programmingLanguage,
    buildStatus: prevBuild?.status,
    buildSummary: prevBuild?.summary,
    testStatus: prevTests?.status,
    testSummary: prevTests?.summary,
  });

  await prisma.agentRun.update({
    where: { projectId },
    data: {
      verificationJson: JSON.stringify(finalScorecard),
      checkpointJson: JSON.stringify({
        phase: "ACTIVE",
        updatedAt: new Date().toISOString(),
      }),
    },
  });

  await appendRunLog(
    projectId,
    "System",
    `Enterprise application ready (${updatedFiles.length} total files; PRD coverage ${finalScorecard.quality?.traceability.coveragePct ?? 100}%).`,
    "success",
    "ACTIVE"
  );
}

/**
 * Post-generation surgical follow-up iteration step.
 */
export async function runIterationStep(params: {
  projectId: string;
  instruction: string;
  createPr: boolean;
}): Promise<{ modifiedFiles: string[]; summary: string }> {
  "use step";

  const { projectId, instruction, createPr } = params;
  const project = await prisma.project.findUnique({ where: { id: projectId } });
  if (!project) throw new Error(`Project '${projectId}' not found.`);

  const budget = await checkProjectBudget(projectId);
  if (!budget.allowed) {
    await appendRunLog(projectId, "Budget Guard", budget.reason || "Budget cap reached.", "warning", "BUDGET_EXCEEDED");
    return { modifiedFiles: [], summary: budget.reason || "Budget cap reached." };
  }

  await appendRunLog(
    projectId,
    "Iteration Agent",
    `Applying surgical follow-up request: "${instruction.slice(0, 140)}"`,
    "info",
    "GENERATING"
  );

  const { config, sandboxEnabled, githubToken, orgPlaybook, overrides } = await getRuntimeContext(project.modelOverrideJson);
  const devPersona = buildPersonaSystemPrompt("developer_agent", {
    language: project.programmingLanguage,
    override: overrides.get("developer_agent"),
    orgPlaybook,
  });

  const loopRes = await runDbAgentLoop({
    projectId,
    agentName: "Iteration Agent",
    language: project.programmingLanguage,
    systemPrompt: `${devPersona.systemPrompt}\n\nYou are performing a targeted surgical follow-up iteration on an existing enterprise workspace. Inspect relevant files with list_files and read_file first, apply minimal clean edits via edit_file (or write_file for new files), and call run_quality_gates and run_security_scan before finishing.`,
    initialPrompt: `Apply the following user change request to the '${project.name}' (${project.programmingLanguage}) codebase:\n\n${instruction}`,
    providerConfig: config,
    tier: devPersona.tier,
    modelOverride: devPersona.modelOverride,
    temperature: 0.15,
    maxTurns: 8,
  });

  const files = await loadAllProjectFiles(projectId);
  const sandboxRes = await runSandboxVerification({
    language: project.programmingLanguage,
    files,
    enabled: sandboxEnabled,
  });

  const scorecard = buildVerificationScorecard(files, {
    language: project.programmingLanguage,
    buildStatus: !sandboxRes.executed ? "pending" : sandboxRes.buildPassed ? "pass" : "fail",
    buildSummary: sandboxRes.buildSummary,
    testStatus: !sandboxRes.executed ? "pending" : sandboxRes.testsPassed ? "pass" : "fail",
    testSummary: sandboxRes.testSummary,
    smokeStatus: sandboxRes.smokeStatus,
    smokeSummary: sandboxRes.smokeSummary,
    smokeEndpoint: sandboxRes.smokeEndpoint,
    smokeStatusCode: sandboxRes.smokeStatusCode,
  });

  await prisma.agentRun.update({
    where: { projectId },
    data: { verificationJson: JSON.stringify(scorecard) },
  });

  if (createPr && project.vcsRepoUrl && githubToken) {
    const prRes = await pushFilesAndCreatePr({
      repoUrl: project.vcsRepoUrl,
      token: githubToken,
      branchName: `valkyrie/${projectId}`,
      commitMessage: `feat(valkyrie): ${instruction.slice(0, 60)}`,
      prTitle: `[Valkyrie] ${project.name}`,
      prBody: `## Valkyrie Follow-Up Iteration\n\n**Request:** ${instruction}\n**Modified Files:** ${loopRes.modifiedFiles.join(", ") || "None"}\n\n**Security Scan:** ${scorecard.security.status.toUpperCase()} (${scorecard.security.highCount} high, ${scorecard.security.mediumCount} medium)`,
      files,
      openPullRequest: true,
    });
    if (prRes.prUrl) {
      await prisma.project.update({ where: { id: projectId }, data: { prUrl: prRes.prUrl } });
    }
    await appendRunLog(projectId, "GitHub Delivery", prRes.message, prRes.success ? "success" : "warning");
  }

  await appendRunLog(
    projectId,
    "Iteration Agent",
    `Iteration complete (${loopRes.modifiedFiles.length} file(s) modified): ${loopRes.summary.slice(0, 240)}`,
    "success",
    "ACTIVE"
  );

  return { modifiedFiles: loopRes.modifiedFiles, summary: loopRes.summary };
}

/**
 * Revise specification documents and rebuild docs/contract.json while paused at AWAITING_APPROVAL.
 */
export async function runSpecRevisionStep(projectId: string, feedback: string): Promise<{
  modifiedFiles: string[];
  waveCount: number;
}> {
  "use step";

  const project = await prisma.project.findUnique({ where: { id: projectId } });
  if (!project) throw new Error(`Project '${projectId}' not found.`);

  const budget = await checkProjectBudget(projectId);
  if (!budget.allowed) {
    await appendRunLog(projectId, "Budget Guard", budget.reason || "Budget cap reached.", "warning");
    throw new Error(budget.reason || "Budget cap reached.");
  }

  await appendRunLog(projectId, "Software Architect", `Revising specifications per feedback: "${feedback.slice(0, 140)}"`, "info");

  const { config, orgPlaybook, overrides } = await getRuntimeContext(project.modelOverrideJson);
  const archPersona = buildPersonaSystemPrompt("software_architect", {
    override: overrides.get("software_architect"),
    orgPlaybook,
  });

  const loopRes = await runDbAgentLoop({
    projectId,
    agentName: "Software Architect",
    language: project.programmingLanguage,
    systemPrompt: `${archPersona.systemPrompt}\n\nRevise only the specification documents under docs/ (prd.md, architecture.md, openapi.yaml, database.md, ui_ux.md, security_threat_model.md, contract.json) to satisfy the user's feedback.`,
    initialPrompt: `Update the project specification documents in docs/ based on this user feedback:\n\n${feedback}`,
    providerConfig: config,
    tier: archPersona.tier,
    modelOverride: archPersona.modelOverride,
    temperature: 0.2,
    maxTurns: 6,
  });

  const files = await loadAllProjectFiles(projectId);
  const contractFile = files.find((f) => f.path === "docs/contract.json");
  const { maxFiles } = getScopeMaxFiles(project.projectScope);
  const contract = parseArchitectureContract(
    contractFile?.content || "",
    project.programmingLanguage,
    project.name,
    maxFiles
  );
  const waves = buildTopologicalWaves(contract.files);

  await prisma.agentRun.update({
    where: { projectId },
    data: {
      contractJson: JSON.stringify({
        moduleName: contract.moduleName,
        sharedContracts: contract.sharedContracts,
        waves: waves.map((w) =>
          w.map((f) => ({
            path: f.path,
            description: f.description,
            role: f.role,
            dependsOn: f.dependsOn,
            exports: f.exports,
            satisfies: f.satisfies || [],
          }))
        ),
      }),
    },
  });

  await appendRunLog(
    projectId,
    "Software Architect",
    `Specifications revised (${loopRes.modifiedFiles.length} doc(s) updated; ${waves.length} DAG wave(s) planned). Ready for approval.`,
    "success",
    "AWAITING_APPROVAL"
  );

  return { modifiedFiles: loopRes.modifiedFiles, waveCount: waves.length };
}

/**
 * Loads persisted checkpoint so a paused/failed/budget-exceeded run resumes from its next incomplete wave.
 */
export async function loadResumePlanStep(projectId: string): Promise<{
  hasContract: boolean;
  completedWaves: number[];
  waves: ContractFileSpec[][];
  moduleName: string;
  sharedContracts: string;
}> {
  "use step";

  const project = await prisma.project.findUnique({
    where: { id: projectId },
    include: { agentRun: true },
  });
  if (!project) throw new Error(`Project '${projectId}' not found.`);

  const files = await loadAllProjectFiles(projectId);
  const contractFile = files.find((f) => f.path === "docs/contract.json");
  if (!contractFile) {
    return { hasContract: false, completedWaves: [], waves: [], moduleName: "", sharedContracts: "" };
  }

  let completedWaves: number[] = [];
  if (project.agentRun?.checkpointJson) {
    try {
      const cp = JSON.parse(project.agentRun.checkpointJson);
      if (Array.isArray(cp.completedWaves)) {
        completedWaves = cp.completedWaves.filter((n: unknown): n is number => typeof n === "number");
      }
    } catch {
      completedWaves = [];
    }
  }

  const { maxFiles } = getScopeMaxFiles(project.projectScope);
  const contract = parseArchitectureContract(
    contractFile.content,
    project.programmingLanguage,
    project.name,
    maxFiles
  );
  const waves = buildTopologicalWaves(contract.files);

  await appendRunLog(
    projectId,
    "System",
    `Resuming workflow from checkpoint (${completedWaves.length}/${waves.length} waves already completed).`,
    "info",
    "GENERATING"
  );

  return {
    hasContract: true,
    completedWaves,
    waves,
    moduleName: contract.moduleName,
    sharedContracts: contract.sharedContracts,
  };
}
