<p align="center">
  <img src="docs/valkyrie-logo.jpg" alt="Valkyrie Logo" width="360" />
</p>

# Valkyrie

**Autonomous multi-agent software engineering platform** that specifies, architects, synthesizes, audits, iterates on, verifies, and deploys full-stack applications across **Go, TypeScript, Python, Java, C++, and C#**.

Powered by a provider-agnostic LLM engine supporting **Google Gemini**, **Anthropic Claude**, **OpenAI GPT**, and local **Ollama** models with prompt caching and automatic cross-provider failover.

---

## Highlights

- **Contract-First DAG Synthesis**: Plans structured module contracts (`docs/contract.json`) and generates code in parallel, dependency-ordered waves with upstream signature context.
- **Greenfield Blueprints & Brownfield Import**: Start from curated Starter Blueprints or shallow-clone an existing HTTPS Git repository to index and iterate on it immediately.
- **Human-in-the-Loop Control**: Inspect planned DAG waves, edit specs inline, or request AI spec revisions before approving code generation — then use surgical **Follow-Up Iterations** to add features or fix bugs without regenerating the workspace.
- **Automated Verification & Audit Trail**: Deterministic OWASP static scanning, containerized 6-language QA Runner (with MCP server support), structured **Verification Scorecards**, and per-file **Unified Diff History**.
- **Enterprise Delivery & Governance**: GitHub Pull Request workflow (`valkyrie/<projectId>`), one-click `.zip` workspace export, SRE IaC generation (Docker, K8s, Terraform), resumable wave checkpoints, per-run & monthly tenant USD spend budgets, AES-256-GCM encrypted API key vault, and dual OAuth 2.0 / `scrypt` password authentication with DB-backed RBAC.

---

## Preview

<p align="center">
  <img src="docs/valkyrie-dashboard-screenshot.jpg" alt="Valkyrie Dashboard" width="840" />
</p>
<p align="center">
  <img src="docs/valkyrie-project-screenshot.jpg" alt="Valkyrie Project Run Telemetry" width="840" />
</p>

---

## Quick Start

```bash
cp .env.example .env          # Configure DATABASE_URL, secrets, and LLM API keys
npm ci
npm run db:generate -w @valkyrie/db && npm run db:push -w @valkyrie/db
npm run dev                   # Web UI: http://localhost:3000 | API: http://localhost:4000
```

Or run the full stack via Docker Compose: `docker compose up -d`.

See **[Getting Started](docs/getting-started.md)** for full environment configuration, testing, and container instructions.

---

## Documentation

| Guide | What's Inside |
| :--- | :--- |
| **[Getting Started](docs/getting-started.md)** | Local setup, environment variables, tests, and Docker Compose quick start. |
| **[Architecture & Codegen](docs/architecture.md)** | System topology, contract-first DAG waves, tool-using agent loop, prompt caching, failover, and resumable checkpoints. |
| **[Security & Governance](docs/security.md)** | AES-256-GCM secret vault, scrypt auth & `HttpOnly` cookies, RBAC, symlink/SSRF defenses, OWASP scanner, and spend budgets. |
| **[Production Deployment](docs/vercel_deployment.md)** | Split cloud deployment on Vercel, Render/Railway/AWS/K8s, managed PostgreSQL, and container registries. |
| **[Orchestrator API Reference](apps/orchestrator/README.md)** | Fastify 5 module layout and complete REST/SSE endpoint documentation. |
| **[QA Runner & MCP Server](apps/qa-runner/README.md)** | 6-language verification daemon, developer test preservation, and stdio MCP tools. |
| **[Web Dashboard Guide](apps/web/README.md)** | Apple Modern Light UI features, Starter Blueprints, File Viewer / Diffs / Inline Editor, and Admin panel. |
