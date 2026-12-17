<p align="center">
  <img src="../../docs/valkyrie-logo.jpg" alt="Valkyrie Logo" width="350" />
</p>

# Valkyrie Orchestrator Backend

The Orchestrator (`@valkyrie/orchestrator`) is the Fastify 5 control plane that coordinates multi-agent planning, contract-first DAG code synthesis, tool-using security/QA/iteration loops, encrypted secret management, budget governance, diff auditing, ZIP exports, and GitHub Pull Request delivery.

---

## Module Architecture

```text
apps/orchestrator/src/
├── index.ts                  # Fastify 5 HTTP/SSE server, RBAC middleware, pipeline orchestration
├── codegen/
│   ├── contracts.ts          # Architecture contract parser, topological DAG scheduler, signature extractor
│   ├── llmClient.ts          # Multi-provider tool calling, prompt caching, tiered routing & failover chain
│   ├── sandboxTools.ts       # Sandboxed list/read/edit/write/run_check tools & static OWASP scanner
│   ├── agentLoop.ts          # Tool-using repair & iteration loop with history compaction
│   ├── pathSafety.ts         # Project ID validation, symlink-safe path resolution, .git guards
│   └── zipBuilder.ts         # Zero-dependency PKZIP archive builder (zlib + CRC-32)
├── platform/
│   ├── securityVault.ts      # AES-256-GCM API key encryption, scrypt password auth, HttpOnly cookies
│   ├── diffTracker.ts        # Pure-TS LCS unified diff generator & .valkyrie/history.json store
│   ├── checkpointStore.ts    # Wave checkpoints, USD budget guards, VerificationScorecard builder
│   ├── repoImporter.ts       # SSRF-safe brownfield HTTPS repo cloner & signature indexer
│   └── githubPr.ts           # GitHub REST API Pull Request creator / idempotent updater
└── __tests__/
    ├── orchestrator.test.ts  # Auth, RBAC, cost, validation & security unit tests
    ├── codegen.test.ts       # DAG waves, surgical edits, OWASP scanner, ZIP builder tests
    └── platform.test.ts      # Vault encryption, scrypt, diffs, checkpoints, budgets, failover tests
```

---

## Key Architectural Features

1. **Contract-First DAG Synthesis**: Partitions planned modules (`docs/contract.json`) into dependency-ordered waves and synthesizes each wave in parallel with upstream public-signature context.
2. **Tool-Using Agentic Loop**: Security repairs, QA fixes, spec revisions, and follow-up feature iterations run on `runToolUsingAgentLoop` with surgical edits and immediate allowlisted verification (`build`, `lint`, `test`, `security_scan`).
3. **Cross-Provider LLM Failover & Prompt Caching**: Supports Google Gemini, Anthropic Claude, OpenAI GPT, and Ollama with native prompt caching, tiered model routing (`coding` vs `fast`), and automatic failover on `429`/`5xx`/`529`.
4. **Encrypted Vault & Dual Auth**: API keys are AES-256-GCM encrypted in `settings.json`; supports both OAuth 2.0 SSO and `scrypt`-verified password auth with `HttpOnly; SameSite=Lax` cookies.
5. **Resumable Checkpoints & Spend Budgets**: Saves per-wave checkpoints in PostgreSQL and `.valkyrie/checkpoint.json`, marks crashed in-flight runs `INTERRUPTED` on boot, and enforces per-run and monthly tenant USD caps (`BUDGET_EXCEEDED`).
6. **Brownfield Repo Import & GitHub PR Delivery**: Clones existing HTTPS repos, indexes their public signatures, tracks unified diffs per edit, and opens/updates Pull Requests on `valkyrie/<projectId>` branches.

---

## REST & SSE API Reference

### Authentication
- `GET /oauth/authorize` — OAuth 2.0 authorization redirect with CSRF `state` and allowlisted `redirect_uri`.
- `POST /oauth/token` — Exchanges an authorization code for a JWT + `HttpOnly` `valkyrie_session` cookie.
- `POST /api/auth/login` — Authenticates email/username + `scrypt`-verified password and sets `valkyrie_session` cookie.
- `POST /api/auth/set-password` — Sets or rotates the authenticated user's password.
- `POST /api/auth/logout` — Clears the `HttpOnly` session cookie.
- `GET /api/auth/me` — Returns the authenticated user's session profile.

### Projects, Pipelines & Iterations
- `GET /api/projects` — Lists tenant-scoped projects (or all projects for admins).
- `POST /api/projects/run` — Creates a greenfield project run or imports an existing HTTPS Git repo (`importRepoUrl`, `budgetUsd`, `projectScope`, `vcsRepo`).
- `GET /api/projects/:id/run` — Returns run details, logs, workspace files, live `costInfo`, DAG `contract.waves`, `verificationReport`, `checkpoint`, `prUrl`, and `budgetUsd`.
- `GET /api/projects/:id/stream` — Server-Sent Events (SSE) real-time log and status stream.
- `GET /api/projects/:id/status` — Lightweight status endpoint (daemon/user auth).
- `POST /api/projects/:id/approve` — Approves `AWAITING_APPROVAL` specs and launches DAG code synthesis.
- `POST /api/projects/:id/revise-specs` — Applies user feedback to `docs/*` planning specs and `docs/contract.json`.
- `POST /api/projects/:id/iterate` — Runs a targeted follow-up feature/fix loop on an existing workspace (`instruction`, `createPr`).
- `POST /api/projects/:id/resume` — Resumes an `INTERRUPTED` or `BUDGET_EXCEEDED` run from its last saved wave checkpoint (with optional `newBudgetUsd`).
- `POST /api/projects/:id/restart` — Resets and restarts a project pipeline.
- `POST /api/projects/:id/cancel` — Cancels an active pipeline or iteration run.
- `DELETE /api/projects/:id` — Deletes a project, run history, and workspace directory.

### Files, Diffs, Export & VCS
- `GET /api/projects/:id/files` — Lists all workspace files and contents (used by QA Runner daemon).
- `GET /api/projects/:id/file?path=...` — Reads a single workspace file safely (symlink & `.git`/`.valkyrie` guarded).
- `PUT /api/projects/:id/file` — Saves inline edits to a workspace file, records a unified diff, and refreshes the security scorecard.
- `GET /api/projects/:id/diffs?path=...` — Returns unified diff revision history (workspace-wide or per file).
- `GET /api/projects/:id/download` — Streams a zero-dependency PKZIP archive of the workspace (capped at 1,000 files / 50 MB).
- `POST /api/projects/:id/create-pr` — Pushes branch `valkyrie/<projectId>` and opens/updates a GitHub Pull Request.

### QA Runner Integration
- `GET /api/projects/pending-qa` — Returns projects currently in `QA_LOOP` awaiting runner verification (`x-valkyrie-qa-key`).
- `POST /api/projects/:id/llm` — Proxies LLM completions for the QA Runner using active provider settings.
- `POST /api/projects/:id/qa-report` — Submits pass/fail QA results, updates `verificationReport`, opens/closes GitHub issues, and triggers surgical Developer fixes or SRE IaC synthesis.

### Administration (Admin Role Only)
- `GET /api/admin/stats` — Real-time aggregated project count, run count, token totals, USD spend, and active engine.
- `GET /api/admin/settings` / `POST /api/admin/settings` — Manages active provider/model, AES-256-GCM encrypted API keys, `fallbackProviders`, `defaultRunBudgetUsd`, and Ollama URL.
- `GET /api/admin/companies` / `POST /api/admin/companies` — Lists and creates tenant organizations.
- `PATCH /api/admin/companies/:id/budget` — Sets or clears a tenant's `monthlyBudgetUsd` cap.
- `GET /api/admin/companies/:id/projects` — Lists projects belonging to a company.
- `GET /api/admin/users` / `POST /api/admin/users` — Lists and provisions users (with optional initial password).
- `PATCH /api/admin/users/:id` / `DELETE /api/admin/users/:id` — Updates user RBAC role/name or removes users (blocks self-deletion).

---

## Local Development & Testing

```bash
# Run orchestrator dev server (port 4000)
npm run dev -w @valkyrie/orchestrator

# Build TypeScript
npm run build -w @valkyrie/orchestrator

# Run unit tests
npm test -w @valkyrie/orchestrator
```

---

## Docker Container Build & Run

```bash
# Build from monorepo root for linux/amd64
docker build --platform linux/amd64 -t valkyrie-orchestrator:latest -f Dockerfile.backend .

# Run container (non-root node user)
docker run -d \
  --name valkyrie-orchestrator \
  -p 4000:4000 \
  --env-file .env \
  -v valkyrie-generated-data:/app/generated \
  valkyrie-orchestrator:latest
```
