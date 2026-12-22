import { prisma } from "@/lib/db";
import { loadSettings } from "@/lib/settings";
import {
  buildPersonaSystemPrompt,
  formatEnterpriseSpecification,
  type EnterpriseArchitectureInput,
} from "@/lib/personas";
import {
  buildContractPrompt,
  buildDependencyContext,
  buildDeterministicScaffolds,
  buildTopologicalWaves,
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

async function getProviderConfig(): Promise<{ config: ProviderConfig; sandboxEnabled: boolean; githubToken: string }> {
  const settings = await loadSettings();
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
 * Stage 1: Planning & Architecture Contract Synthesis (PLANNING -> AWAITING_APPROVAL)
 */
export async function runPlanningStageStep(projectId: string): Promise<{
  ok: boolean;
  budgetExceeded?: boolean;
  cancelled?: boolean;
  waveCount: number;
  fileCount: number;
}> {
  "use step";

  if (await isRunCancelled(projectId)) {
    return { ok: false, cancelled: true, waveCount: 0, fileCount: 0 };
  }

  const project = await prisma.project.findUnique({ where: { id: projectId } });
  if (!project) throw new Error(`Project '${projectId}' not found.`);

  const budget = await checkProjectBudget(projectId);
  if (!budget.allowed) {
    await appendRunLog(projectId, "Budget Guard", budget.reason || "Budget exceeded", "warning", "BUDGET_EXCEEDED");
    return { ok: false, budgetExceeded: true, waveCount: 0, fileCount: 0 };
  }

  let eaInput: EnterpriseArchitectureInput | null = null;
  if (project.architectureInputJson) {
    try {
      eaInput = JSON.parse(project.architectureInputJson) as EnterpriseArchitectureInput;
    } catch {
      eaInput = null;
    }
  }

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

  const { config } = await getProviderConfig();

  await appendRunLog(
    projectId,
    "Product Manager",
    `Analyzing ${project.inputMode === "enterprise_architecture" ? "Enterprise Architecture specification" : "one-shot prompt"} and drafting PRD...`,
    "info",
    "PLANNING"
  );

  const pmPersona = buildPersonaSystemPrompt("product_manager");
  const prdRes = await callLlmText({
    config,
    systemPrompt: pmPersona.systemPrompt,
    userPrompt: `${brief}\n\nGenerate the complete Product Requirements Document (docs/prd.md).`,
    temperature: pmPersona.temperature,
    tier: "reasoning",
  });
  await recordTokenUsage(projectId, prdRes.providerUsed, prdRes.inputTokens, prdRes.outputTokens);
  await upsertProjectFile({
    projectId,
    filePath: "docs/prd.md",
    content: prdRes.text.trim() + "\n",
    agent: "Product Manager",
    reason: "Initial PRD specification",
    role: "docs",
  });
  await appendRunLog(projectId, "Product Manager", "Completed docs/prd.md.", "success");

  if (await isRunCancelled(projectId)) return { ok: false, cancelled: true, waveCount: 0, fileCount: 0 };

  // Run Architecture, Data, UI/UX, and Security planning in parallel for low latency
  await appendRunLog(
    projectId,
    "Software Architect",
    "Synthesizing System Architecture, Data Schema, UI/UX Spec, and Security Threat Model in parallel...",
    "info"
  );

  const archPersona = buildPersonaSystemPrompt("software_architect");
  const dataPersona = buildPersonaSystemPrompt("data_architect");
  const uiPersona = buildPersonaSystemPrompt("ui_ux_designer");
  const secPersona = buildPersonaSystemPrompt("security_engineer");

  const sharedContext = `${brief}\n\n## Approved PRD\n${prdRes.text.slice(0, 12_000)}`;

  const [archRes, dataRes, uiRes, secRes] = await Promise.all([
    callLlmText({
      config,
      systemPrompt: archPersona.systemPrompt,
      cacheablePrefix: sharedContext,
      userPrompt: `Produce docs/architecture.md for this ${project.programmingLanguage} enterprise application targeting ${project.deployTarget} and ${project.dbPlatform}.`,
      temperature: archPersona.temperature,
      tier: "reasoning",
    }),
    callLlmText({
      config,
      systemPrompt: dataPersona.systemPrompt,
      cacheablePrefix: sharedContext,
      userPrompt: `Produce docs/database.md for database platform '${project.dbPlatform}'.`,
      temperature: dataPersona.temperature,
      tier: "fast",
    }),
    callLlmText({
      config,
      systemPrompt: uiPersona.systemPrompt,
      cacheablePrefix: sharedContext,
      userPrompt: "Assess UI requirements and produce docs/ui_ux.md (or '[NO_UI_REQUIRED]').",
      temperature: uiPersona.temperature,
      tier: "fast",
    }),
    callLlmText({
      config,
      systemPrompt: secPersona.systemPrompt,
      cacheablePrefix: sharedContext,
      userPrompt: "Produce docs/security_threat_model.md with STRIDE threats, RBAC/Auth controls, and OWASP guardrails.",
      temperature: secPersona.temperature,
      tier: "fast",
    }),
  ]);

  await recordBatchTokenUsage(
    projectId,
    [archRes, dataRes, uiRes, secRes].map((r) => ({
      provider: r.providerUsed,
      promptTokens: r.inputTokens,
      completionTokens: r.outputTokens,
    }))
  );

  await Promise.all([
    upsertProjectFile({ projectId, filePath: "docs/architecture.md", content: archRes.text.trim() + "\n", agent: "Software Architect", reason: "Initial system architecture", role: "docs" }),
    upsertProjectFile({ projectId, filePath: "docs/database.md", content: dataRes.text.trim() + "\n", agent: "Data Architect", reason: "Initial data architecture", role: "docs" }),
    upsertProjectFile({ projectId, filePath: "docs/ui_ux.md", content: uiRes.text.trim() + "\n", agent: "UI/UX Designer", reason: "Initial UI/UX spec", role: "docs" }),
    upsertProjectFile({ projectId, filePath: "docs/security_threat_model.md", content: secRes.text.trim() + "\n", agent: "Security Engineer", reason: "Initial threat model", role: "docs" }),
  ]);

  // Build machine-readable contract.json & DAG waves
  await appendRunLog(projectId, "Software Architect", "Building Contract-First Dependency DAG (docs/contract.json)...", "info");
  const { maxFiles, instruction } = getScopeMaxFiles(project.projectScope);
  const contractPrompt = buildContractPrompt({
    language: project.programmingLanguage,
    projectName: project.name,
    scopeInstruction: instruction,
    prd: prdRes.text,
    architecture: archRes.text,
    database: dataRes.text,
    ui: uiRes.text,
    security: secRes.text,
  });

  const contractRes = await callLlmText({
    config,
    systemPrompt: archPersona.systemPrompt,
    userPrompt: contractPrompt,
    temperature: 0.1,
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
          }))
        ),
      }),
      checkpointJson: JSON.stringify({
        phase: "AWAITING_APPROVAL",
        completedWaves: [],
        completedFiles: [],
        updatedAt: new Date().toISOString(),
      }),
    },
  });

  await appendRunLog(
    projectId,
    "System",
    `Planning complete: ${contract.files.length} modules organized into ${waves.length} dependency wave(s). Paused for human review and approval.`,
    "success",
    "AWAITING_APPROVAL"
  );

  return { ok: true, waveCount: waves.length, fileCount: contract.files.length };
}

/**
 * Stage 2a: Prepare deterministic scaffolds & load latest contract (including any user spec edits).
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
    `Approval received. Starting Contract-First DAG synthesis across ${waves.length} topological wave(s)...`,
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
 * Stage 2b: Synthesize a single topological wave of files with upstream dependency context.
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
  const dbDoc = fileMap.get("docs/database.md") || "";
  const secDoc = fileMap.get("docs/security_threat_model.md") || "";

  const cacheablePrefix = [
    `# Project: ${project.name} (${project.programmingLanguage} / ${project.deployTarget} / ${project.dbPlatform})`,
    `Module Name: ${moduleName}`,
    sharedContracts ? `\n## Shared Architecture Contracts\n${sharedContracts}` : "",
    prd ? `\n## PRD Summary\n${prd.slice(0, 4500)}` : "",
    arch ? `\n## Architecture Summary\n${arch.slice(0, 5000)}` : "",
    dbDoc ? `\n## Database Schema\n${dbDoc.slice(0, 3500)}` : "",
    secDoc ? `\n## Security Controls\n${secDoc.slice(0, 2500)}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const { config } = await getProviderConfig();
  const devPersona = buildPersonaSystemPrompt("developer_agent");

  await appendRunLog(
    projectId,
    "Developer Agent",
    `Wave ${waveIndex + 1}/${totalWaves}: synthesizing ${waveFiles.map((f) => f.path).join(", ")}`,
    "info"
  );

  const generatedPaths: string[] = [];

  // Bounded parallel generation within the wave (3 concurrent files at a time)
  for (let i = 0; i < waveFiles.length; i += 3) {
    const batch = waveFiles.slice(i, i + 3);
    const results = await Promise.all(
      batch.map(async (spec) => {
        const depContext = buildDependencyContext(spec, fileMap, 14_000);
        const prompt = [
          `Synthesize the complete, production-ready source code for file: \`${spec.path}\``,
          `Role: ${spec.role}`,
          `Responsibility: ${spec.description}`,
          spec.exports.length > 0 ? `Required Exported Symbols: ${spec.exports.join(", ")}` : "",
          depContext ? `\n## Upstream Dependencies & Signatures\n${depContext}` : "",
          "\nSTRICT RULES:",
          "- Match every upstream import path, type, struct field, and function signature verbatim.",
          "- Zero '// TODO' stubs, placeholders, or omitted code.",
          "- Parameterize all SQL queries; never hardcode secrets or disable TLS verification.",
          "- Output ONLY the raw file contents (no markdown prose).",
        ]
          .filter(Boolean)
          .join("\n");

        const res = await callLlmText({
          config,
          systemPrompt: devPersona.systemPrompt,
          cacheablePrefix,
          userPrompt: prompt,
          temperature: devPersona.temperature,
          tier: "coding",
        });

        const cleanContent = stripCodeFences(res.text);
        await upsertProjectFile({
          projectId,
          filePath: spec.path,
          content: cleanContent,
          agent: "Developer Agent",
          reason: `Wave ${waveIndex + 1} DAG synthesis`,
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

  // Persist wave checkpoint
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
 * Stage 3: Deterministic OWASP Security Scan & Surgical Self-Healing (AUDITING)
 */
export async function runSecurityAuditStep(projectId: string): Promise<{
  highCount: number;
  mediumCount: number;
}> {
  "use step";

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

    const { config } = await getProviderConfig();
    const secArch = buildPersonaSystemPrompt("security_architect");

    await runDbAgentLoop({
      projectId,
      agentName: "Security Architect",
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
 * Stage 4: Optional Vercel Sandbox Build & Test Verification + Surgical QA Self-Healing (VERIFYING)
 */
export async function runVerificationStep(projectId: string): Promise<{
  executed: boolean;
  buildPassed: boolean;
  testsPassed: boolean;
}> {
  "use step";

  const project = await prisma.project.findUnique({ where: { id: projectId } });
  if (!project) throw new Error(`Project '${projectId}' not found.`);

  const { config, sandboxEnabled } = await getProviderConfig();

  await appendRunLog(
    projectId,
    "QA Engineer",
    sandboxEnabled
      ? "Spinning up isolated Vercel Sandbox microVM for live build & test verification..."
      : "Computing static verification scorecard (enable Vercel Sandbox in /admin for live microVM build/test execution)...",
    "info",
    "VERIFYING"
  );

  let files = await loadAllProjectFiles(projectId);
  let sandboxRes = await runSandboxVerification({
    language: project.programmingLanguage,
    files,
    enabled: sandboxEnabled,
  });

  // One surgical self-healing round if sandbox build or tests failed
  if (sandboxRes.executed && (!sandboxRes.buildPassed || !sandboxRes.testsPassed) && sandboxRes.errors.length > 0) {
    await appendRunLog(
      projectId,
      "QA Engineer",
      `Sandbox verification failed (${sandboxRes.buildPassed ? "tests" : "build"}). Launching surgical repair loop...`,
      "warning"
    );

    const qaPersona = buildPersonaSystemPrompt("qa_engineer");
    await runDbAgentLoop({
      projectId,
      agentName: "QA Engineer",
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
      : "Static verification scorecard updated.",
    scorecard.overallStatus === "fail" ? "warning" : "success"
  );

  return {
    executed: sandboxRes.executed,
    buildPassed: sandboxRes.buildPassed,
    testsPassed: sandboxRes.testsPassed,
  };
}

/**
 * Stage 5: SRE IaC, GitHub Actions CI, and Technical Documentation (DOCUMENTING -> ACTIVE)
 */
export async function generateSreAndDocsStep(projectId: string): Promise<void> {
  "use step";

  const project = await prisma.project.findUnique({ where: { id: projectId } });
  if (!project) throw new Error(`Project '${projectId}' not found.`);

  await appendRunLog(
    projectId,
    "Site Reliability Engineer",
    `Synthesizing Docker, Kubernetes, Terraform (${project.deployTarget}), GitHub Actions CI, README.md, and OpenAPI docs...`,
    "info",
    "DOCUMENTING"
  );

  const files = await loadAllProjectFiles(projectId);
  const fileListSummary = files.map((f) => `- ${f.path} (${f.role})`).join("\n");
  const prd = files.find((f) => f.path === "docs/prd.md")?.content.slice(0, 3000) || "";
  const arch = files.find((f) => f.path === "docs/architecture.md")?.content.slice(0, 3500) || "";

  const { config } = await getProviderConfig();
  const srePersona = buildPersonaSystemPrompt("sre");
  const writerPersona = buildPersonaSystemPrompt("tech_writer");

  const [sreRes, docsRes] = await Promise.all([
    callLlmText({
      config,
      systemPrompt: srePersona.systemPrompt,
      userPrompt: `Generate complete Infrastructure as Code and CI manifests for '${project.name}' (${project.programmingLanguage}, cloud: ${project.deployTarget}, db: ${project.dbPlatform}).

Workspace files:
${fileListSummary}

Output EXACTLY these 6 files separated by '## <path>' headers:
## Dockerfile
## docker-compose.yml
## deploy/k8s/deployment.yaml
## deploy/k8s/service.yaml
## deploy/terraform/main.tf
## .github/workflows/ci.yml`,
      temperature: srePersona.temperature,
      tier: "fast",
    }),
    callLlmText({
      config,
      systemPrompt: writerPersona.systemPrompt,
      userPrompt: `Generate complete documentation for '${project.name}' (${project.programmingLanguage}, cloud: ${project.deployTarget}, db: ${project.dbPlatform}).

PRD excerpt:
${prd}

Architecture excerpt:
${arch}

Workspace files:
${fileListSummary}

Output EXACTLY these 2 files separated by '## <path>' headers:
## README.md
## docs/api.md`,
      temperature: writerPersona.temperature,
      tier: "fast",
    }),
  ]);

  await recordBatchTokenUsage(projectId, [
    { provider: sreRes.providerUsed, promptTokens: sreRes.inputTokens, completionTokens: sreRes.outputTokens },
    { provider: docsRes.providerUsed, promptTokens: docsRes.inputTokens, completionTokens: docsRes.outputTokens },
  ]);

  const sreFiles = parseMultiFileMarkdown(sreRes.text);
  const docFiles = parseMultiFileMarkdown(docsRes.text);

  await Promise.all([
    ...sreFiles.map((f) =>
      upsertProjectFile({
        projectId,
        filePath: f.path,
        content: f.content,
        agent: "Site Reliability Engineer",
        reason: "SRE IaC & CI synthesis",
        role: "infra",
      })
    ),
    ...docFiles.map((f) =>
      upsertProjectFile({
        projectId,
        filePath: f.path,
        content: f.content,
        agent: "Technical Writer",
        reason: "Documentation synthesis",
        role: "docs",
      })
    ),
  ]);

  // Refresh final verification scorecard preserving prior build/test status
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
    `Enterprise application ready (${updatedFiles.length} total files). You can inspect diffs, iterate surgically, export ZIP, or open a GitHub PR.`,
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

  const { config, sandboxEnabled, githubToken } = await getProviderConfig();
  const devPersona = buildPersonaSystemPrompt("developer_agent");

  const loopRes = await runDbAgentLoop({
    projectId,
    agentName: "Iteration Agent",
    systemPrompt: `${devPersona.systemPrompt}\n\nYou are performing a targeted surgical follow-up iteration on an existing enterprise workspace. Inspect relevant files with list_files and read_file first, then apply minimal clean edits via edit_file (or write_file for new files), and call run_security_scan before finishing.`,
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

  const { config } = await getProviderConfig();
  const archPersona = buildPersonaSystemPrompt("software_architect");

  const loopRes = await runDbAgentLoop({
    projectId,
    agentName: "Software Architect",
    systemPrompt: `${archPersona.systemPrompt}\n\nRevise only the specification documents under docs/ (prd.md, architecture.md, database.md, ui_ux.md, security_threat_model.md, contract.json) to satisfy the user's feedback.`,
    initialPrompt: `Update the project specification documents in docs/ based on this user feedback:\n\n${feedback}`,
    providerConfig: config,
    temperature: 0.2,
    maxTurns: 6,
  });

  // Re-parse docs/contract.json so DAG visualization reflects any updates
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
