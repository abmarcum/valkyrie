# Valkyrie Architecture & Code Generation Pipeline

This document describes how Valkyrie's orchestrator, code synthesis engine, QA runner, and web dashboard work together end-to-end.

---

## System Topology

```text
┌─────────────────────────────┐         HTTPS / SSE          ┌──────────────────────────────────────────┐
│     Next.js Web App         │ ◄──────────────────────────► │      Fastify 5 Orchestrator              │
│   (apps/web, port 3000)     │   Bearer JWT / HttpOnly      │     (apps/orchestrator, port 4000)       │
│  • Apple Modern Light UI    │   Session Cookie             │  • src/codegen/*  (DAG & Agentic Loop)   │
│  • Blueprints & Repo Import │                              │  • src/platform/* (Vault, Diffs, PRs)    │
│  • Diff Viewer & Scorecard  │                              └──────┬───────────────────────────┬───────┘
└─────────────────────────────┘                                     │                           │
                                                     Prisma Client  │        HTTP + Internal    │
                                                                    ▼        Daemon Secret      ▼
                                                        ┌─────────────────────┐    ┌───────────────────────┐
                                                        │   PostgreSQL DB     │    │   QA Runner / MCP     │
                                                        │  (packages/db)      │    │   (apps/qa-runner)    │
                                                        │  Tenants, Users,    │    │  Multi-lang sandbox   │
                                                        │  Projects, Runs     │    │  Go/TS/Py/Java/C++/C# │
                                                        └─────────────────────┘    └───────────────────────┘
```

- **Decoupled Frontend**: `apps/web` never accesses the database directly; all state, SSE streaming, file previews, diffs, and admin actions flow exclusively through the Fastify API.
- **Persistent Workspace Sandboxes**: Generated and imported codebases live under `generated/<projectId>/` on the orchestrator host, with internal metadata (unified diff history and wave checkpoints) isolated in `.valkyrie/` (automatically excluded from ZIP exports, file listings, and `.gitignore`).

---

## Contract-First DAG Code Synthesis (`apps/orchestrator/src/codegen/`)

Instead of dumping an entire application into a single giant LLM prompt, Valkyrie synthesizes code in deterministic, dependency-ordered waves:

1. **Planning & Approval Gate (`PLANNING` → `AWAITING_APPROVAL`)**:
   - Product Manager, Software Architect, Data Architect, and UI/UX Designer generate `docs/prd.md`, `docs/architecture.md`, `data/database.md`, and `docs/ui_ux.md`.
   - The pipeline pauses at `AWAITING_APPROVAL` so engineers can inspect the planned DAG waves, edit any specification file inline (`PUT /api/projects/:id/file`), or request AI-driven spec revisions (`POST /api/projects/:id/revise-specs`).
2. **Structured Architecture Contract (`contracts.ts`)**:
   - `parseArchitectureContract` parses `docs/contract.json` defining `moduleName`, `sharedContracts`, dependencies, and each planned module's `path`, `role` (`config`, `types`, `schema`, `service`, `handler`, `ui`, `test`, `infra`), `dependsOn`, and `exports`.
   - `ensureDeterministicScaffolds` creates reliable baseline files (`.gitignore`, `tsconfig.json`, etc.) without wasting LLM tokens.
3. **Topological Wave Execution (`buildTopologicalWaves`)**:
   - Modules are partitioned into cycle-safe topological waves (e.g., Wave 1: `go.mod` / `package.json`, Wave 2: data models/types, Wave 3: services, Wave 4: handlers/UI, Wave 5: unit tests).
   - Each wave synthesizes modules in parallel (bounded concurrency) while injecting `buildDependencyContext` (upstream file contents and extracted public signatures via `extractPublicSignatures`) so imports, struct fields, and method signatures match across files.
4. **Tiered Model Routing, Prompt Caching & Cross-Provider Failover (`llmClient.ts`)**:
   - `selectModelForTier` routes heavy architecture/coding turns to the configured primary model (`coding`/`reasoning` tier) and lightweight documentation tasks to low-cost `fast` tier models (configurable via `ENABLE_MODEL_ROUTING`).
   - Stable project context is sent via native provider prompt caching (e.g., Anthropic `ephemeral` cache blocks) to cut input token costs across waves.
   - `resolveFailoverChain` automatically fails over to configured secondary providers (with valid encrypted credentials) if the primary provider suffers a rate limit (`429`) or outage (`5xx`/`529`).

---

## Tool-Using Agentic Loop (`agentLoop.ts` & `sandboxTools.ts`)

Security repairs, QA failure fixes, spec revisions, and post-generation iterations all run on the shared tool-using agent loop (`runToolUsingAgentLoop`), giving agents 5 sandboxed tools:

| Tool | Purpose |
| :--- | :--- |
| `list_files` | Lists workspace files with byte sizes (skipping `.git`, `.valkyrie`, `node_modules`, build dirs). |
| `read_file` | Reads line-numbered slices (`startLine`–`endLine`) up to bounded char limits. |
| `edit_file` | Applies unique substring surgical search-and-replace (`applySurgicalEdit`) and records a unified diff. |
| `write_file` | Creates or replaces a file safely (under 512 KB) and records a unified diff. |
| `run_check` | Runs allowlisted checks (`build`, `lint`, `test`, `security_scan`) with sensitive env vars stripped. |

- Read-only tool batches execute in parallel for lower latency; mutating tools execute serially.
- History compaction (`compactMessageHistory`) and output truncation (`boundToolResultContent`) prevent context-window bloat during multi-turn repair loops.

---

## Platform Services (`apps/orchestrator/src/platform/`)

| Module | Responsibility |
| :--- | :--- |
| [`securityVault.ts`](../apps/orchestrator/src/platform/securityVault.ts) | AES-256-GCM encryption for stored API keys, `scrypt` password hashing/verification, and `HttpOnly` cookie parsing/formatting. |
| [`diffTracker.ts`](../apps/orchestrator/src/platform/diffTracker.ts) | Pure-TypeScript LCS unified diff computation and persistent revision log in `.valkyrie/history.json`. |
| [`checkpointStore.ts`](../apps/orchestrator/src/platform/checkpointStore.ts) | Wave/phase checkpoint persistence, USD budget guard (`checkBudgetGuard`), and structured `VerificationScorecard` aggregation. |
| [`repoImporter.ts`](../apps/orchestrator/src/platform/repoImporter.ts) | SSRF-guarded HTTPS shallow clone, automatic language detection, and public-signature indexing for brownfield repos. |
| [`githubPr.ts`](../apps/orchestrator/src/platform/githubPr.ts) | GitHub REST API Pull Request creation and idempotent updates for `valkyrie/<projectId>` feature branches. |
| [`zipBuilder.ts`](../apps/orchestrator/src/codegen/zipBuilder.ts) | Pure Node.js PKZIP archive generator (`zlib.deflateRawSync` + IEEE 802.3 CRC-32, zero external dependencies). |

---

## Resumable Checkpoints & Spend Budgets

- After every completed synthesis wave, Valkyrie saves a `PipelineCheckpoint` to both `AgentRun.checkpointJson` and `.valkyrie/checkpoint.json`.
- On orchestrator startup, any runs left in-flight (`PLANNING`, `GENERATING`, `AUDITING`, `DOCUMENTING`) from a prior crash are automatically transitioned to `INTERRUPTED`.
- Before each wave or iteration, `checkBudgetGuard` compares current run spend and cumulative monthly tenant spend against configured USD limits. If exceeded, the run pauses cleanly in `BUDGET_EXCEEDED`.
- Clicking **Resume from Checkpoint** (`POST /api/projects/:id/resume`) reuses already-synthesized files on disk and continues from the next incomplete wave.
