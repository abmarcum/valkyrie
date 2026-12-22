import { prisma } from "@/lib/db";
import { loadSettings } from "@/lib/settings";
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
  recordBatchTokenUsage,
  recordTokenUsage,
  upsertProjectFile,
} from "@/lib/codegen/workspace-store";
import { runDbAgentLoop } from "@/lib/codegen/agent-loop";
import { runSandboxVerification } from "@/lib/delivery/sandbox";
import { pushFilesAndCreatePr } from "@/lib/delivery/github-api";
import { isValidFilePath, normalizeVirtualPath } from "@/lib/codegen/path-safety";

async function getRuntimeContext(): Promise<{
  config: ProviderConfig;
  sandboxEnabled: boolean;
  githubToken: string;
  orgPlaybook: string;
  overrides: Awaited<ReturnType<typeof loadPersonaOverridesMap>>;
}> {
  const [settings, overrides] = await Promise.all([loadSettings(), loadPersonaOverridesMap()]);
  return {
    config: {
      provider: settings.selectedProvider,
      model: settings.selectedModel,
      anthropicApiKey: settings.anthropicApiKey,
      googleApiKey: settings.googleApiKey,
      openaiApiKey: settings.openaiApiKey,
      fallbackProviders: settings.fallbackProviders,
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

/**
 * Stage 1: Planning, Enterprise ADRs, OpenAPI 3.1 Contract & Dependency DAG
 */
export async function runPlanningStageStep(projectId: string): Promise<{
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

  const eaInput = parseEaInput(project.architectureInputJson);
  const isEaMode = project.inputMode === "enterprise_architecture";
  const hasCompliance = Boolean(eaInput?.complianceFrameworks && eaInput.complianceFrameworks.length > 0);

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

  const { config, orgPlaybook, overrides } = await getRuntimeContext();

  // 1a. Optional Enterprise Architect ADR normalization (when in EA mode)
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
      userPrompt: `${brief}\n\nGenerate docs/adr/0001-enterprise-architecture.md with numbered architectural invariants (INV-001..).`,
      temperature: eaPersona.temperature,
      tier: eaPersona.tier,
    });
    adrText = adrRes.text.trim();
    await recordTokenUsage(projectId, adrRes.providerUsed, adrRes.inputTokens, adrRes.outputTokens);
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

  // 1b. Product Manager PRD with traceable FR-*/NFR-*/SEC-* IDs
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
  });
  const prdRes = await callLlmText({
    config,
    systemPrompt: pmPersona.systemPrompt,
    userPrompt: `${brief}${adrText ? `\n\n## Enterprise ADR Invariants\n${adrText.slice(0, 6000)}` : ""}\n\nGenerate docs/prd.md.`,
    temperature: pmPersona.temperature,
    tier: pmPersona.tier,
  });
  await recordTokenUsage(projectId, prdRes.providerUsed, prdRes.inputTokens, prdRes.outputTokens);
  await upsertProjectFile({
    projectId,
    filePath: "docs/prd.md",
    content: prdRes.text.trim() + "\n",
    agent: "Product Manager",
    reason: "Initial traceable PRD specification",
    role: "docs",
  });
  await appendRunLog(projectId, "Product Manager", "Completed docs/prd.md.", "success");

  if (await isRunCancelled(projectId)) {
    return { ok: false, autopilot: project.autopilot, cancelled: true, waveCount: 0, fileCount: 0 };
  }

  // 1c. Parallel Architecture, OpenAPI 3.1 Contract, Data Schema, UI/UX, and Security Threat Model
  await appendRunLog(
    projectId,
    "Software Architect",
    "Synthesizing Architecture, OpenAPI 3.1 Contract, Data Schema, UI/UX Spec, and Security Threat Model in parallel...",
    "info"
  );

  const archPersona = buildPersonaSystemPrompt("software_architect", {
    override: overrides.get("software_architect"),
    orgPlaybook,
  });
  const apiPersona = buildPersonaSystemPrompt("api_designer", {
    override: overrides.get("api_designer"),
    orgPlaybook,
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

  const sharedContext = [
    brief,
    adrText ? `\n## Enterprise ADR\n${adrText.slice(0, 5000)}` : "",
    `\n## Approved PRD\n${prdRes.text.slice(0, 12_000)}`,
  ]
    .filter(Boolean)
    .join("\n");

  const [archRes, apiRes, dataRes, uiRes, secRes] = await Promise.all([
    callLlmText({
      config,
      systemPrompt: archPersona.systemPrompt,
      cacheablePrefix: sharedContext,
      userPrompt: `Produce docs/architecture.md for this ${project.programmingLanguage} enterprise application targeting ${project.deployTarget} and ${project.dbPlatform}.`,
      temperature: archPersona.temperature,
      tier: archPersona.tier,
    }),
    apiPersona.enabled
      ? callLlmText({
          config,
          systemPrompt: apiPersona.systemPrompt,
          cacheablePrefix: sharedContext,
          userPrompt: `Produce canonical OpenAPI 3.1 YAML (docs/openapi.yaml) for '${project.name}'.`,
          temperature: apiPersona.temperature,
          tier: apiPersona.tier,
        })
      : Promise.resolve(null),
    callLlmText({
      config,
      systemPrompt: dataPersona.systemPrompt,
      cacheablePrefix: sharedContext,
      userPrompt: `Produce docs/database.md for database platform '${project.dbPlatform}'.`,
      temperature: dataPersona.temperature,
      tier: dataPersona.tier,
    }),
    callLlmText({
      config,
      systemPrompt: uiPersona.systemPrompt,
      cacheablePrefix: sharedContext,
      userPrompt: "Assess UI requirements and produce docs/ui_ux.md (or '[NO_UI_REQUIRED]').",
      temperature: uiPersona.temperature,
      tier: uiPersona.tier,
    }),
    callLlmText({
      config,
      systemPrompt: secPersona.systemPrompt,
      cacheablePrefix: sharedContext,
      userPrompt: "Produce docs/security_threat_model.md with STRIDE threats, RBAC/Auth controls, and OWASP guardrails.",
      temperature: secPersona.temperature,
      tier: secPersona.tier,
    }),
  ]);

  const tokenBatch = [archRes, apiRes, dataRes, uiRes, secRes]
    .filter((r): r is NonNullable<typeof r> => Boolean(r))
    .map((r) => ({
      provider: r.providerUsed,
      promptTokens: r.inputTokens,
      completionTokens: r.outputTokens,
    }));
  await recordBatchTokenUsage(projectId, tokenBatch);

  const openApiClean = apiRes ? stripCodeFences(apiRes.text) : "";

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
    upsertProjectFile({ projectId, filePath: "docs/database.md", content: dataRes.text.trim() + "\n", agent: "Data Architect", reason: "Initial data architecture", role: "docs" }),
    upsertProjectFile({ projectId, filePath: "docs/ui_ux.md", content: uiRes.text.trim() + "\n", agent: "UI/UX Designer", reason: "Initial UI/UX spec", role: "docs" }),
    upsertProjectFile({ projectId, filePath: "docs/security_threat_model.md", content: secRes.text.trim() + "\n", agent: "Security Engineer", reason: "Initial threat model", role: "docs" }),
  ]);

  // 1d. Machine-Readable Contract & DAG
  await appendRunLog(projectId, "Software Architect", "Building Contract-First Dependency DAG with FR-* traceability (docs/contract.json)...", "info");
  const { maxFiles, instruction } = getScopeMaxFiles(project.projectScope);
  const contractPrompt = buildContractPrompt({
    language: project.programmingLanguage,
    projectName: project.name,
    scopeInstruction: instruction,
    prd: prdRes.text,
    architecture: archRes.text,
    openapi: openApiClean || undefined,
    database: dataRes.text,
    ui: uiRes.text,
    security: secRes.text,
  });

  const contractRes = await callLlmText({
    config,
    systemPrompt: archPersona.systemPrompt,
    userPrompt: contractPrompt,
    temperature: 0.08,
    tier: "reasoning",
  });
  await recordTokenUsage(projectId, contractRes.providerUsed, contractRes.inputTokens, contractRes.outputTokens);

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

  const { config, orgPlaybook, overrides } = await getRuntimeContext();

  await appendRunLog(
    projectId,
    "Developer Agent",
    `Wave ${waveIndex + 1}/${totalWaves}: synthesizing ${waveFiles.map((f) => `${f.path} [${f.role}]`).join(", ")}`,
    "info"
  );

  const generatedPaths: string[] = [];

  for (let i = 0; i < waveFiles.length; i += 3) {
    const batch = waveFiles.slice(i, i + 3);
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
          promptTokens: res.inputTokens,
          completionTokens: res.outputTokens,
        };
      })
    );

    await recordBatchTokenUsage(
      projectId,
      results.map((r) => ({
        provider: r.provider,
        promptTokens: r.promptTokens,
        completionTokens: r.completionTokens,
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

  const { config, orgPlaybook, overrides } = await getRuntimeContext();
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
        initialPrompt: `Resolve all static quality findings below using read_file, edit_file (or write_file for .env.example), and verify with run_quality_gates:\n\n${findingLines || "(No static findings; address missing PRD traceability)"}${missingNote}`,
        providerConfig: config,
        temperature: reviewerCfg.temperature,
        maxTurns: 6,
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
    });
    await recordTokenUsage(projectId, compRes.providerUsed, compRes.inputTokens, compRes.outputTokens);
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

    const { config, orgPlaybook, overrides } = await getRuntimeContext();
    const secArch = buildPersonaSystemPrompt("security_architect", {
      language,
      override: overrides.get("security_architect"),
      orgPlaybook,
    });

    await runDbAgentLoop({
      projectId,
      agentName: "Security Architect",
      language,
      systemPrompt: secArch.systemPrompt,
      initialPrompt: `Remediate all of the following OWASP static security findings using read_file and edit_file, then call run_security_scan to confirm zero findings remain:\n\n${summary}`,
      providerConfig: config,
      temperature: secArch.temperature,
      maxTurns: 6,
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

  const { config, sandboxEnabled, orgPlaybook, overrides } = await getRuntimeContext();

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

  if (sandboxRes.executed && (!sandboxRes.buildPassed || !sandboxRes.testsPassed) && sandboxRes.errors.length > 0) {
    await appendRunLog(
      projectId,
      "QA Engineer",
      `Sandbox verification failed (${sandboxRes.buildPassed ? "tests" : "build"}). Launching surgical repair loop...`,
      "warning"
    );

    const qaPersona = buildPersonaSystemPrompt("qa_engineer", {
      language: project.programmingLanguage,
      override: overrides.get("qa_engineer"),
      orgPlaybook,
    });
    await runDbAgentLoop({
      projectId,
      agentName: "QA Engineer",
      language: project.programmingLanguage,
      systemPrompt: qaPersona.systemPrompt,
      initialPrompt: `The ${project.programmingLanguage} project failed automated verification in Vercel Sandbox.\n\nErrors:\n${sandboxRes.errors.join("\n\n")}\n\nLogs:\n${sandboxRes.logs.join("\n").slice(0, 4000)}\n\nUse list_files, read_file, and edit_file to fix the root cause without deleting legitimate tests.`,
      providerConfig: config,
      temperature: qaPersona.temperature,
      maxTurns: 6,
    });

    files = await loadAllProjectFiles(projectId);
    sandboxRes = await runSandboxVerification({
      language: project.programmingLanguage,
      files,
      enabled: sandboxEnabled,
    });
  }

  const scorecard = buildVerificationScorecard(files, {
    language: project.programmingLanguage,
    buildStatus: !sandboxRes.executed ? "pending" : sandboxRes.buildPassed ? "pass" : "fail",
    buildSummary: sandboxRes.buildSummary,
    testStatus: !sandboxRes.executed ? "pending" : sandboxRes.testsPassed ? "pass" : "fail",
    testSummary: sandboxRes.testSummary,
  });

  await prisma.agentRun.update({
    where: { projectId },
    data: { verificationJson: JSON.stringify(scorecard) },
  });

  await appendRunLog(
    projectId,
    "QA Engineer",
    sandboxRes.executed
      ? `Sandbox verification complete: Build=${scorecard.build.status.toUpperCase()}, Tests=${scorecard.tests.status.toUpperCase()}.`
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

  const { config, orgPlaybook, overrides } = await getRuntimeContext();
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

  const [sreRes, obsRes, docsRes] = await Promise.all([
    callLlmText({
      config,
      systemPrompt: srePersona.systemPrompt,
      userPrompt: `Generate complete Infrastructure as Code and CI manifests for '${project.name}' (${project.programmingLanguage}, cloud: ${project.deployTarget}, db: ${project.dbPlatform}).

Workspace files:
${fileListSummary}

Detected Environment Variables: ${envListText}

Real Manifests & Entrypoint Signatures:
${manifestAndHandlerContext.slice(0, 9000)}

Output EXACTLY these 6 files separated by '## <path>' headers:
## Dockerfile
## docker-compose.yml
## deploy/k8s/deployment.yaml
## deploy/k8s/service.yaml
## deploy/terraform/main.tf
## .github/workflows/ci.yml`,
      temperature: srePersona.temperature,
      tier: srePersona.tier,
    }),
    obsPersona.enabled
      ? callLlmText({
          config,
          systemPrompt: obsPersona.systemPrompt,
          userPrompt: `Generate SLO alerting rules and an itemized Cloud FinOps estimate for '${project.name}' (${project.programmingLanguage}, cloud: ${project.deployTarget}, db: ${project.dbPlatform}, scope: ${project.projectScope}).

Architecture excerpt:
${arch}

Output EXACTLY these 2 files separated by '## <path>' headers:
## deploy/observability/alerts.yml
## docs/finops.md`,
          temperature: obsPersona.temperature,
          tier: obsPersona.tier,
        })
      : Promise.resolve(null),
    callLlmText({
      config,
      systemPrompt: writerPersona.systemPrompt,
      userPrompt: `Generate complete, accurate documentation and .env.example for '${project.name}' (${project.programmingLanguage}, cloud: ${project.deployTarget}, db: ${project.dbPlatform}).

PRD excerpt:
${prd}

OpenAPI 3.1 Contract:
${openApi}

Detected Environment Variables (MUST ALL be documented in .env.example and README.md):
${envListText}

Real Manifests & Handler Signatures:
${manifestAndHandlerContext.slice(0, 7000)}

Workspace files:
${fileListSummary}

Output EXACTLY these 3 files separated by '## <path>' headers:
## README.md
## docs/api.md
## .env.example`,
      temperature: writerPersona.temperature,
      tier: writerPersona.tier,
    }),
  ]);

  await recordBatchTokenUsage(
    projectId,
    [sreRes, obsRes, docsRes]
      .filter((r): r is NonNullable<typeof r> => Boolean(r))
      .map((r) => ({
        provider: r.providerUsed,
        promptTokens: r.inputTokens,
        completionTokens: r.outputTokens,
      }))
  );

  const sreFiles = parseMultiFileMarkdown(sreRes.text);
  const obsFiles = obsRes ? parseMultiFileMarkdown(obsRes.text) : [];
  const docFiles = parseMultiFileMarkdown(docsRes.text);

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

  const { config, sandboxEnabled, githubToken, orgPlaybook, overrides } = await getRuntimeContext();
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

  const { config, orgPlaybook, overrides } = await getRuntimeContext();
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
