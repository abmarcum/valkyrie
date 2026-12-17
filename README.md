<p align="center">
  <img src="docs/valkyrie-logo.jpg" alt="Valkyrie Logo" width="400" />
</p>

# Valkyrie: Autonomous Multi-Agent Software Factory

Valkyrie is a full-stack autonomous AI software engineering platform that specifies, architects, synthesizes, audits, verifies, iterates on, and deploys production-grade software applications. Powered by a provider-agnostic LLM engine supporting **Google Gemini**, **Anthropic Claude**, **OpenAI GPT**, and local **Ollama** models with **automatic cross-provider failover**, Valkyrie orchestrates specialized engineering agents through a contract-first dependency DAG, tool-using surgical repair loops, automated QA testing, and SRE deployment workflows.

---

## Documentation Index

- **[Architecture & Codegen Pipeline](docs/architecture.md)** — Contract-first DAG waves, tool-using repair & iteration loops, prompt caching, cross-provider failover, wave checkpoints, and brownfield repository import.
- **[Security & Governance Model](docs/security.md)** — AES-256-GCM secret vault, scrypt password auth & `HttpOnly` cookies, RBAC, symlink/path-traversal guards, static OWASP scanner, sandbox isolation, rate limiting, and spend budgets.
- **[Production Deployment Guide](docs/vercel_deployment.md)** — Split deployment across Vercel (Next.js frontend), persistent Cloud VM/Docker/Kubernetes (Fastify orchestrator + QA runner), and PostgreSQL.
- **[Orchestrator Backend & API Reference](apps/orchestrator/README.md)** — Complete REST & SSE endpoint reference, module layout, and container instructions.
- **[QA Runner & MCP Server Guide](apps/qa-runner/README.md)** — Multi-language test runner daemon and stdio Model Context Protocol (MCP) server tools.
- **[Web Dashboard Guide](apps/web/README.md)** — Apple-inspired light UI, starter blueprints, DAG visualization, inline spec editor, unified diff viewer, and Admin control panel.

---

## Platform Overview

<p align="center">
  <b>Builder Dashboard &amp; Project Specification</b><br />
  <img src="docs/valkyrie-dashboard-screenshot.jpg" alt="Valkyrie Dashboard Screenshot" width="900" />
</p>

<br />

<p align="center">
  <b>Agent Pipeline Execution &amp; Real-Time Telemetry</b><br />
  <img src="docs/valkyrie-project-screenshot.jpg" alt="Valkyrie Project Execution Screenshot" width="900" />
</p>

---

## Key Platform Capabilities

### Autonomous Code Synthesis & Iteration
- **Contract-First DAG Synthesis**: Generates a structured `docs/contract.json` manifest (module paths, roles, exported symbols, and dependency edges), partitions files into topological waves, and synthesizes each wave in parallel with upstream public-signature context.
- **6-Language Multi-Framework Suite**: Generates and verifies code in **Go** (Fiber/Gin), **TypeScript** (Next.js/Node), **Python** (FastAPI/Django), **Java** (Spring Boot/Maven), **C++** (CMake/STL), and **C#** (.NET 8/ASP.NET Core).
- **Interactive Follow-Up Iteration**: Request new features, refactors, or bug fixes on any completed or imported workspace (`POST /api/projects/:id/iterate`) — the Iteration Agent applies surgical edits via workspace tools without regenerating the repository.
- **Brownfield Repository Import**: Shallow-clone an existing HTTPS Git repository, automatically detect its language, index public signatures into `docs/imported_context.md`, run an initial OWASP scan, and iterate immediately.
- **Editable Specs & AI Revisions Before Approval**: During the `AWAITING_APPROVAL` gate, edit `docs/prd.md`, `docs/architecture.md`, `data/database.md`, or `docs/contract.json` inline or submit natural-language revision feedback before launching code synthesis.
- **Starter Blueprint Templates**: One-click presets on the Dashboard for Go Fiber REST + PostgreSQL, TypeScript SaaS API, Python FastAPI + Redis, and Java Spring Boot.

### Verification, Telemetry & Delivery
- **Verification & Release Scorecard**: Structured pass/warn/fail scorecard surfacing static OWASP findings (with direct file links), build status, QA test results, and GitHub Pull Request links.
- **Per-File Unified Diff History**: Every autonomous agent edit (Security Architect, QA fix, Iteration Agent) and inline manual edit automatically records a unified diff viewable inside the File Viewer modal.
- **GitHub Pull Request Workflow & One-Click `.zip` Export**: Push generated code to a feature branch (`valkyrie/<projectId>`) and open/update a GitHub Pull Request with verification summaries, copy `git clone` commands, or download the entire workspace as a zero-dependency PKZIP archive (`GET /api/projects/:id/download`).
- **Live SRE Infrastructure as Code (IaC)**: Synthesizes `Dockerfile`, `docker-compose.yml`, `deploy/k8s/deployment.yaml`, `deploy/k8s/service.yaml`, and `deploy/terraform/main.tf` upon QA pass.

### Enterprise Reliability & Security
- **Resumable Wave Checkpoints & Crash Recovery**: Checkpoints completed waves in PostgreSQL and `.valkyrie/checkpoint.json`. Interrupted runs recover into a resumable `INTERRUPTED` state on restart so completed files are reused on resume.
- **Spend Budget Caps & Automatic LLM Failover**: Enforce per-run and per-tenant monthly USD spend limits (pausing cleanly at `BUDGET_EXCEEDED` with resumable override) and configure automatic multi-provider failover across Google, Anthropic, OpenAI, and Ollama.
- **AES-256-GCM Secret Vault & Dual Auth**: Provider API keys are encrypted at rest in `settings.json`; users can sign in via OAuth 2.0 SSO or `scrypt`-verified email/password with `HttpOnly; SameSite=Lax` session cookies and database-enforced RBAC (`admin`, `developer`, `user`, `viewer`).

---

## Monorepo Architecture

```text
├── apps/
│   ├── orchestrator/       # Fastify 5 API, DAG codegen engine, tool-using agent loop,
│   │   ├── src/codegen/    #   contracts, llmClient (failover/caching), sandboxTools, agentLoop, pathSafety, zipBuilder
│   │   └── src/platform/   #   securityVault, diffTracker, checkpointStore, repoImporter, githubPr
│   ├── qa-runner/          # Universal multi-language compiler/test daemon & stdio MCP server
│   └── web/                # Next.js 16 Apple-light UI (blueprints, DAG viewer, diff modal, scorecard, admin)
├── packages/
│   └── db/                 # Prisma schema (PostgreSQL / SQLite prep script) & tenant seed script
├── personas/
│   └── agents.json         # System prompts, role definitions, and temperatures for each agent
└── docs/                   # Architecture, Security, and Production Deployment guides
```

---

## Agent Pipeline Flow

```text
[Product Manager] ──► [Software Architect] ──► [Data Architect] ──► [UI/UX Designer]
                                                                          │
                                                                          ▼
                                               [AWAITING_APPROVAL: Inspect DAG / Inline Edit / AI Spec Revisions]
                                                                          │
                                                                          ▼
                                       [Contract-First Topological DAG Waves (Parallel Synthesis + Checkpoints)]
                                                                          │
                                                                          ▼
                               [Static OWASP Scan + Build Check] ──(if issues)──► [Tool-Using Security Repair Loop]
                                                                          │
                                                                          ▼
                                          [Tech Writer (Fast Tier)] ──► [Local Verification-First Git Commit]
                                                                          │
                                                                          ▼
                                 [QA Runner (Containerized Build & Tests)] ──(if failed)──► [Surgical Developer Fix]
                                                                          │
                                                                          ▼
                                  [SRE Deployer (Docker/K8s/Terraform)] ──► [GitHub Push / Automated Pull Request]
                                                                          │
                                                                          ▼
                                          [ACTIVE: Follow-Up Surgical Iterations / Diff Audit / ZIP Download]
```

---

## Configuration & Environment Variables

Copy `.env.example` to `.env` at the repository root and configure your keys and secrets:

```ini
# Database (PostgreSQL recommended for production; SQLite supported locally)
DATABASE_URL="postgresql://valkyrie:valkyrie@localhost:5432/valkyrie"

# Security & Session Secrets (generate strong random values in production)
JWT_SECRET="replace-with-strong-random-secret"
VALKYRIE_ENCRYPTION_KEY="replace-with-strong-vault-passphrase"
ORCHESTRATOR_INTERNAL_SECRET="replace-with-strong-daemon-secret"
ALLOWED_ORIGINS="http://localhost:3000"

# LLM Provider API Keys (or configure encrypted keys via /admin UI)
GEMINI_API_KEY="your-gemini-key"
ANTHROPIC_API_KEY="your-anthropic-key"
OPENAI_API_KEY="your-openai-key"
OLLAMA_IP="http://127.0.0.1:11434"

# Optional VCS / PR Workflow
GITHUB_TOKEN="your-github-token"
GITHUB_PR_WORKFLOW="false"

# Optional Optimization & Observability
COHERE_API_KEY="your-cohere-key"
ENABLE_MODEL_ROUTING="true"
ALLOW_LOCAL_CODE_EXECUTION="false"
LANGCHAIN_TRACING_V2="false"
LANGCHAIN_API_KEY="your-langsmith-key"
LANGCHAIN_PROJECT="valkyrie"
```

---

## Local Development

### 1. Install Dependencies & Sync Database Schema
```bash
npm ci
npm run db:generate -w @valkyrie/db
npm run db:push -w @valkyrie/db
```

### 2. Start Development Servers
```bash
npm run dev
```
- **Web Dashboard**: `http://localhost:3000`
- **Orchestrator API**: `http://localhost:4000`

### 3. Run Build & Unit Tests
```bash
npm run build
npm test
```

---

## QA Runner & MCP Server

### Run One-Off QA Pipeline Verification
```bash
npm run start -w @valkyrie/qa-runner -- --project <project-id>
```

### Start as a Model Context Protocol (MCP) Server
Exposes workspace inspection, editing, and QA verification tools (`run_qa_tests`, `verify_app_startup`, `list_files`, `read_file`, `edit_file`) over `stdio`:
```bash
npm run start -w @valkyrie/qa-runner -- --mcp
```

---

## Containerized Deployment (Docker & Docker Compose)

All three container definitions run as **non-root users** with multi-stage layer caching:
- **Orchestrator**: [Dockerfile.backend](Dockerfile.backend)
- **Web Dashboard**: [Dockerfile.web](Dockerfile.web)
- **Multi-Language QA Runner**: [apps/qa-runner/Dockerfile](apps/qa-runner/Dockerfile)

### Quick Start with Docker Compose
```bash
docker compose up -d
```

### Building Individual Images (`linux/amd64`)
```bash
docker build --platform linux/amd64 -f Dockerfile.backend -t valkyrie-orchestrator:latest .
docker build --platform linux/amd64 -f Dockerfile.web -t valkyrie-web:latest .
docker build --platform linux/amd64 -f apps/qa-runner/Dockerfile -t valkyrie-qa-runner:latest .
```

### Running the QA Runner Daemon Container
```bash
docker run -d \
  --name valkyrie-qa-runner \
  --restart unless-stopped \
  -e ORCHESTRATOR_URL=http://host.docker.internal:4000 \
  -e ORCHESTRATOR_INTERNAL_SECRET="$ORCHESTRATOR_INTERNAL_SECRET" \
  valkyrie-qa-runner:latest
```

For full cloud deployment instructions (Vercel + Render/Railway/AWS + PostgreSQL), see **[docs/vercel_deployment.md](docs/vercel_deployment.md)**.
