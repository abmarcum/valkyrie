# Architecture & Workflow Engine

Valkyrie v2 is a **100% Vercel-native** autonomous enterprise application studio. Unlike traditional multi-service orchestrators that require long-lived Docker containers, Redis workers, and persistent disks, Valkyrie runs as a single unified **Next.js 16 App Router** deployment powered by **Vercel Fluid Compute**, **Vercel Workflow SDK**, **PostgreSQL (Prisma)**, and optional **Vercel Sandbox** microVMs.

![Valkyrie Project Workspace](valkyrie-project-screenshot.jpg)

---

## System Architecture

```mermaid
flowchart LR
  User["Browser / CLI / GitHub Webhook"] --> Next["Next.js 16 App Router\n(Vercel Fluid Compute)"]
  Next --> Auth["Auth & Governance\nJWT / OIDC PKCE / vk_live_* / RBAC"]
  Next --> DB[("PostgreSQL (Neon / Supabase)\nPrisma ORM + AES-256-GCM Vault")]
  Next --> WF["Vercel Workflow SDK\n(Durable Steps + createHook)"]
  WF --> LLM["3-Tier Multi-Provider LLM Router\nAnthropic · Google Gemini · OpenAI"]
  WF --> Gates["Deterministic OWASP &\nStatic Quality Gates"]
  WF --> Sandbox["Optional @vercel/sandbox\nFirecracker MicroVM QA"]
  WF --> Delivery["Pure-HTTPS Delivery\nGitHub Git Data API · Vercel Preview · ZIP"]
```

### Design Principles

- **Zero local disk & zero in-memory cross-request state**: Every generated file, unified diff, wave checkpoint, log entry, cost counter, encrypted secret, tenant, and user lives in PostgreSQL (`prisma/schema.prisma`).
- **Durable execution without timeouts**: Generation, iteration, and checkpoint resumption run as durable Vercel Workflows (`src/workflows/generate-app.ts`, `src/workflows/iterate-app.ts`, `src/workflows/resume-app.ts`) decomposed into atomic `"use step"` functions (`src/workflows/steps.ts`).
- **Zero-cost human-in-the-loop pause**: Approval gates suspend execution via `createHook()` with zero compute billing while paused, then wake instantly via `resumeHook()` when approved in `/project/[id]` or via the REST API.
- **No `git` binary required**: Brownfield repository imports, atomic multi-file branch commits, and Pull Request creation use pure-HTTPS GitHub REST / Git Data APIs (`src/lib/delivery/github-api.ts`).

---

## Input Modes

Valkyrie supports three workspace initialization modes from `/dashboard`:

| Mode | Purpose | Key Capabilities |
| :--- | :--- | :--- |
| **One-Shot Prompt** | Rapid greenfield generation | Free-form prompt + curated Enterprise Starter Blueprints (`src/lib/blueprints.ts`), language/cloud/DB selection, Single-Service or Multi-Service Monorepo topology, Autopilot toggle. |
| **Enterprise Architecture** | Regulated & complex systems | Structured EA canvas (system name, domain, architecture style, bounded contexts, compliance frameworks `SOC2`/`HIPAA`/`PCI-DSS`/`ISO27001`/`GDPR`/`FedRAMP`, auth strategy, SLAs, integration patterns, data governance) + document ingestion (`.pdf`, `.md`, `.yaml`, `.json`, `.mmd`, `.sql`, `.proto`). |
| **Brownfield GitHub Import** | Modernizing or extending existing repos | Imports an existing GitHub repository directly into the PostgreSQL workspace via GitHub Trees & Blobs API so surgical follow-up iterations and audits run without cloning to disk. |

---

## Six-Stage Durable Pipeline

Every greenfield run progresses through six deterministic stages tracked in `AgentRun.status`:

```mermaid
flowchart LR
  P["1. PLANNING\nADRs · PRD · OpenAPI 3.1\nAsyncAPI · DAG Contract"] --> A{"2. APPROVAL\nAutopilot or\nDurable Hook?"}
  A -->|Revise Specs| P
  A -->|Approve| G["3. GENERATING\nTopological Waves\n(3 Parallel Files/Batch)"]
  G --> R["4. REVIEWING\nStatic Quality Gates\nCode Review · Compliance\nSBOM · Red-Team · A11y"]
  R --> AU["5. AUDITING & VERIFYING\nOWASP Scan & Remediation\nOptional Vercel Sandbox QA"]
  AU --> D["6. DOCUMENTING -> ACTIVE\nDocker · K8s · Terraform\nCI · FinOps · k6 · Runbook · README"]
```

### Stage Details

1. **Planning (`PLANNING`)**:
   - Retrieves relevant organization standards from the **Enterprise Knowledge Base** via BM25 RAG (`src/lib/knowledge.ts`) and injects the **Organization Engineering Playbook**.
   - Generates `docs/adr/0001-enterprise-architecture.md` (EA mode), traceable `docs/prd.md` (`FR-*` / `NFR-*` / `SEC-*` IDs), `docs/architecture.md` (with Mermaid diagrams), canonical `docs/openapi.yaml` (OpenAPI 3.1), `docs/database.md`, `docs/ui_ux.md`, `docs/security_threat_model.md`, plus conditional `docs/asyncapi.yaml` and `docs/ai_architecture.md` + `evals/cases.json`.
   - Builds the machine-readable `docs/contract.json` dependency graph (`src/lib/codegen/contracts.ts`) and computes cycle-safe **topological waves**.
2. **Human Approval Gate (`AWAITING_APPROVAL`)**:
   - Unless **Autopilot** is enabled, the workflow pauses at zero cost.
   - Engineers can inspect specs, edit the **Visual DAG Editor** (`PUT /api/projects/[id]/contract`), request **Spec Revisions** (`POST /api/projects/[id]/revise-specs`), or click **Approve & Synthesize** (`POST /api/projects/[id]/approve`).
3. **Contract-First Topological Wave Synthesis (`GENERATING`)**:
   - Generates deterministic project scaffolds first, then executes each DAG wave in parallel batches of 3 files, routing each file role (`model`, `repository`, `service`, `handler`, `ui`, `test`, `config`) to its specialist persona (`src/lib/personas.ts`).
   - Upstream exported signatures and dependency context are injected verbatim so downstream files match exact types, imports, and OpenAPI routes.
   - Each completed wave persists a checkpoint (`AgentRun.checkpointJson`), enabling **Resume from Checkpoint** (`POST /api/projects/[id]/resume`) if a run stops due to budget cap or transient failure.
4. **Code Review, Compliance & Red-Team (`REVIEWING`)**:
   - Runs zero-cost static quality gates (`src/lib/codegen/quality-gates.ts`): stub/TODO detection, broken relative imports, missing `package.json`/`go.mod`/`requirements.txt` dependencies, undocumented env vars, and PRD `FR-*`/`SEC-*` traceability.
   - If findings exist, **Principal Code Reviewer** runs a multi-turn DB-backed agent loop (`src/lib/codegen/agent-loop.ts`) using `list_files`, `read_file`, `edit_file`, `write_file`, and `run_quality_gates`.
   - Runs **Compliance Auditor** (when compliance frameworks are set), **Supply-Chain & SBOM Auditor** (`.github/dependabot.yml` + `docs/sbom_policy.md`), **Red-Team Penetration Tester** (adversarial security tests), and **Accessibility & i18n Specialist** (when UI is present).
5. **Security Audit & Verification (`AUDITING` → `VERIFYING`)**:
   - Runs static OWASP scanning (`src/lib/codegen/security-scan.ts`); any findings trigger **Security Architect** surgical remediation.
   - When **Vercel Sandbox** (`@vercel/sandbox`) is enabled in `/admin`, boots an isolated Firecracker microVM (`src/lib/verification/vercel-sandbox.ts`) to run native compilation and unit tests, with **QA Engineer** automatic repair on failure.
6. **Code-Grounded Delivery Artifacts (`DOCUMENTING` → `ACTIVE`)**:
   - Extracts real manifest files, handler signatures, and detected environment variables from the generated code so IaC and docs match reality.
   - Synthesizes `Dockerfile`, `docker-compose.yml`, Kubernetes manifests, Terraform (`deploy/terraform/main.tf`), GitHub Actions CI, SLO alerts + FinOps cost estimate, k6 load tests, zero-downtime SQL migrations (`up`/`down`), Incident Response Runbook, `README.md`, `docs/api.md`, and `.env.example`.

---

## Visual Studio & Delivery Channels

Inside `/project/[id]`, teams get four synchronized workspace views and four delivery paths:

- **Files & Diffs**: Browse generated source code and inspect per-file unified diffs across every agent revision (`src/components/DiffViewer.tsx`).
- **Architecture Diagrams**: Interactive Mermaid renderer (`src/components/MermaidDiagram.tsx`) extracting diagrams from `docs/architecture.md`, `docs/database.md`, and ADRs with SVG sanitization.
- **OpenAPI 3.1 Explorer**: Interactive endpoint explorer (`src/components/OpenApiExplorer.tsx`) parsed directly from `docs/openapi.yaml`.
- **Visual DAG Editor**: Add, reorder, or adjust wave dependencies and `FR-*` traceability in `docs/contract.json` (`src/components/DagContractEditor.tsx`) before synthesis.
- **Surgical Follow-Up Iterations**: Describe targeted changes (`POST /api/projects/[id]/iterate`) without regenerating the project, optionally auto-pushing an updated GitHub PR.
- **Delivery**:
  - **GitHub Pull Request** (`POST /api/projects/[id]/pr`) with optional Two-Person Peer Approval Gate.
  - **GitHub Webhook Auto-Fix** (`POST /api/webhooks/github`): Mention `@valkyrie` on a PR or let failed CI checks trigger automated surgical remediation.
  - **One-Click Vercel Preview Deploy** (`POST /api/projects/[id]/deploy-preview`) via Vercel Deployments API (`src/lib/delivery/vercel-deploy.ts`).
  - **ZIP Export** (`GET /api/projects/[id]/download`) using pure-TypeScript PKZIP (`src/lib/codegen/zip.ts`).

---

## Supported Target Stacks

| Language | Generated Build & Test Conventions |
| :--- | :--- |
| **TypeScript / Node.js** | Strict TypeScript, `package.json`, Zod validation, Vitest unit & security tests |
| **Go** | Idiomatic `go.mod`, `context.Context` propagation, wrapped errors, `go test -race ./...` |
| **Python** | FastAPI / Pydantic v2, typed async services, `requirements.txt`, `pytest` |
| **Java** | Spring Boot / Maven `pom.xml`, DTO validation, JUnit 5 |
| **C# / .NET** | ASP.NET Core `.csproj`, nullable reference types, xUnit |
| **C++** | Modern C++20, CMakeLists.txt, GoogleTest |
