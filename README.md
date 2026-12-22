<p align="center">
  <img src="docs/valkyrie-logo.jpg" alt="Valkyrie Logo" width="320" />
</p>

# Valkyrie (Vercel-Native v2)

**Autonomous multi-agent enterprise application studio** running **100% natively on Vercel** — generating production-ready, security-audited, IaC-equipped applications across **TypeScript, Go, Python, Java, C#, and C++** from either a **One-Shot Prompt** or an **Enterprise Architecture Specification**.

---

## Highlights

- **Dual Input Studio**:
  - **One-Shot Prompt Mode** + curated Enterprise Starter Blueprints.
  - **Enterprise Architecture Mode**: structured EA canvas (bounded contexts, architecture style, compliance frameworks `SOC2`/`HIPAA`/`PCI-DSS`/`ISO27001`/`GDPR`, auth strategy, SLAs, integration patterns, data governance) + spec document ingestion (`.pdf`, `.md`, `.yaml`, `.json`, `.mmd`, `.sql`, `.proto`).
  - **Brownfield GitHub Import**: pure-HTTPS import via GitHub Trees & Blobs API (no `git` binary required).
- **100% Vercel-Native Architecture**:
  - Single unified **Next.js 16 App Router** application with **Fluid Compute** and **Vercel Workflow SDK** (`"use workflow"` / `"use step"`).
  - Zero local disk state & zero in-memory cross-request maps — all generated files, unified diffs, checkpoints, encrypted API keys, tenants, and users live in **PostgreSQL** via Prisma.
  - Zero-cost durable human-in-the-loop approval gates via `createHook` / `resumeHook`.
- **25 Specialized Enterprise Personas & Org RAG**:
  - Planning: Enterprise Architect (ADRs), Product Manager (`FR-*`/`SEC-*` PRDs), Software Architect, API Contract Designer (`docs/openapi.yaml`), Data Architect, UI/UX Designer, Security Engineer, Event & Integration Architect (`docs/asyncapi.yaml`), AI/LLM Systems Engineer (`evals/cases.json`).
  - Role-Specialized Synthesis: Staff Backend Developer, Database Engineer, Frontend Engineer, QA Engineer, Data Migration Specialist (up/down SQL).
  - Review, Red-Team & Governance: Principal Code Reviewer, Security Architect, Red-Team Pentester, Compliance Auditor, Supply-Chain & SBOM Auditor (Dependabot), Accessibility & i18n Specialist.
  - Delivery & Operations: Site Reliability Engineer (Docker/K8s/Terraform/CI), Observability & FinOps Architect, Performance & Load Engineer (k6), Incident Runbook Author, Technical Writer.
  - Customizable per-persona overrides, Organization Engineering Playbook, and an **Enterprise Knowledge Base** (Golden Templates / internal SDKs / RFCs auto-retrieved via BM25 RAG).
- **Visual Studio, Benchmarking & Enterprise Delivery**:
  - **One-Shot Prompt**, **Enterprise Architecture Canvas**, **Multi-Service Monorepo Mode**, **Autopilot vs. Durable Approval Gate**, and **Resume from Checkpoint**.
  - Interactive **Mermaid Architecture Diagrams**, **OpenAPI 3.1 Endpoint Explorer**, **Visual DAG Contract Editor**, and **Model A/B Benchmarking Arena** (`/benchmarks`).
  - Deterministic **OWASP & Quality Gates** (stubs, imports, manifest deps, env vars, PRD traceability), optional **Vercel Sandbox** (`@vercel/sandbox`) microVM QA, **One-Click Vercel Live Preview Deployments**, pure-HTTPS **GitHub PR Delivery** (with Two-Person Peer Approval Gate for HIPAA/PCI-DSS/FedRAMP + `/api/webhooks/github` CI/PR auto-fix), and `.zip` export.
  - **Enterprise Governance**: AES-256-GCM encrypted vault, Enterprise **OIDC SSO** (PKCE), `scrypt` password auth, revocable `vk_live_...` CLI/CI API tokens, multi-tenant RBAC, USD spend budgets, and an **Immutable Enterprise Audit Log**.

---

## Quick Start (Local)

```bash
cp .env.example .env       # Set DATABASE_URL, secrets, and at least one LLM API key
npm install
npm run db:generate && npm run db:push
npm run dev                # http://localhost:3000
```

## Deploy to Vercel

See **[Vercel Deployment Guide](docs/deployment.md)** for one-click Vercel + Neon/Supabase Postgres + optional Vercel Sandbox configuration.
