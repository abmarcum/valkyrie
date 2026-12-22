<p align="center">
  <img src="docs/valkyrie-logo.jpg" alt="Valkyrie Logo" width="280" />
</p>

<h1 align="center">Valkyrie</h1>

<p align="center">
  <strong>Autonomous multi-agent enterprise application studio — running 100% natively on Vercel.</strong><br/>
  Architect, synthesize, review, security-audit, test, and deliver production applications across <strong>TypeScript, Go, Python, Java, C#, and C++</strong> from a <strong>One-Shot Prompt</strong>, an <strong>Enterprise Architecture spec</strong>, or an existing <strong>GitHub repository</strong>.
</p>

---

## Overview

Valkyrie replaces fragile single-prompt code generation with a **6-stage durable workflow** powered by **Next.js 16**, **Vercel Fluid Compute**, **Vercel Workflow SDK**, **PostgreSQL (Prisma)**, and optional **Vercel Sandbox** microVMs.

- **25 Specialized Personas with 3-Tier Model Routing** — Automatically routes planning/review to reasoning models (`claude-opus-5-6`, `gemini-4-carbon`, `gpt-6.3-astra`), parallel wave codegen to coding models (`claude-sonnet-5-6`, `gemini-4-neon`, `gpt-6.2-sol`), and IaC/docs/audits to fast models (`claude-haiku-5-5`, `gemini-3.8-flash`, `gpt-6-luna`).
- **Contract-First DAG Synthesis** — Generates traceable `FR-*`/`SEC-*` PRDs, OpenAPI 3.1 / AsyncAPI 3.0 specs, Mermaid diagrams, and a cycle-safe topological file DAG before writing a single line of code.
- **Deterministic Quality & OWASP Gates** — Zero-cost static scanning for stubs, broken imports, missing manifest deps, undocumented env vars, PRD coverage, and OWASP vulnerabilities — plus optional isolated `@vercel/sandbox` microVM build & test verification.
- **Enterprise Governance & Delivery** — AES-256-GCM secret vault, OIDC SSO (PKCE), revocable `vk_live_...` API tokens, multi-tenant RBAC & USD caps, Two-Person PR Peer Approval, GitHub PR & `@valkyrie` webhook auto-fix, One-Click Vercel Preview deploys, and Model A/B Benchmarking.

---

## Screenshots

### Enterprise Application Studio (`/dashboard`)
![Valkyrie Studio Dashboard](docs/valkyrie-dashboard-screenshot.jpg)

### Project Workspace, Scorecard & Code Viewer (`/project/[id]`)
![Valkyrie Project Workspace](docs/valkyrie-project-screenshot.jpg)

---

## Quick Start

```bash
cp .env.example .env.local   # Configure DATABASE_URL, JWT_SECRET, VALKYRIE_ENCRYPTION_KEY, and an LLM key
npm install
npm run db:generate && npm run db:push
npm run dev                  # Open http://localhost:3000
```

---

## Documentation

| Guide | What's Covered |
| :--- | :--- |
| **[Architecture & Workflow Engine](docs/architecture.md)** | 100% Vercel-native stack, 6-stage durable pipeline, dual input modes, Contract-First DAG synthesis, visual studio (Mermaid, OpenAPI 3.1, Visual DAG Editor), and delivery channels. |
| **[25 Personas & 3-Tier Model Routing](docs/personas-and-models.md)** | Complete catalog of all 25 enterprise personas, 3-tier model routing & per-persona overrides, Organization Playbook, Knowledge Base (BM25 RAG), and Model A/B Benchmarking Arena. |
| **[Security & Enterprise Governance](docs/security-and-governance.md)** | AES-256-GCM vault, OIDC SSO (PKCE), API tokens, multi-tenant RBAC, Two-Person PR Approval Gate, Upstash Redis rate limiting, OWASP/Quality gates, and immutable audit log. |
| **[REST API & CLI Reference](docs/api-reference.md)** | Complete endpoint reference and `curl` examples using `vk_live_...` Bearer tokens for CI/CD automation and webhooks. |
| **[Vercel Deployment Guide](docs/deployment.md)** | Step-by-step Vercel + Neon/Supabase Postgres + environment variables + GitHub Webhook + optional Vercel Sandbox setup. |
