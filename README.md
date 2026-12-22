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
- **Contract-First DAG Synthesis**:
  - Plans PRDs, system architecture, DB schemas, UI/UX specs, STRIDE threat models, and `docs/contract.json`.
  - Synthesizes code in cycle-safe topological waves with upstream public-signature context, prompt caching, tiered model routing, and automatic cross-provider failover (**Anthropic Claude**, **Google Gemini**, **OpenAI GPT**).
- **Automated Verification & Delivery**:
  - Always-on deterministic **OWASP static security scanner** with surgical self-healing agent loop.
  - Optional **Vercel Sandbox** (`@vercel/sandbox`) Firecracker microVM build & test verification.
  - Complete SRE IaC (`Dockerfile`, `docker-compose.yml`, Kubernetes, Terraform, GitHub Actions CI), pure-Node `.zip` export, and pure-HTTPS **GitHub Pull Request** delivery via GitHub Git Data API.
- **Enterprise Governance**:
  - AES-256-GCM encrypted provider key vault, `scrypt` password hashing + `HttpOnly` session cookies, multi-tenant RBAC (`admin`, `developer`, `user`, `viewer`), per-run & monthly tenant USD spend caps, plus optional Quick-Start onboarding mode.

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
