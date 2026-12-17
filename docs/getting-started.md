# Getting Started with Valkyrie

This guide covers local development setup, environment configuration, running tests, and launching the Docker Compose stack.

---

## Prerequisites

- **Node.js 20+** and **npm 10+**
- **PostgreSQL 15+** (or SQLite for lightweight local evaluation)
- At least one LLM provider key (**Google Gemini**, **Anthropic Claude**, **OpenAI**), or a local **Ollama** server
- Optional: **Docker** for running the multi-language QA Runner container or full Compose stack

---

## 1. Clone & Install

```bash
git clone <your-valkyrie-repo-url>
cd valkyrie
npm ci
```

---

## 2. Configure Environment Variables

Copy `.env.example` to `.env` at the repository root:

```bash
cp .env.example .env
```

| Variable | Default / Example | Purpose |
| :--- | :--- | :--- |
| `DATABASE_URL` | `postgresql://valkyrie:valkyrie@localhost:5432/valkyrie` | Prisma database connection string. |
| `JWT_SECRET` | Strong random string | Signs user session JWTs. |
| `VALKYRIE_ENCRYPTION_KEY` | Strong random passphrase | AES-256-GCM encryption key for stored LLM API keys. |
| `ORCHESTRATOR_INTERNAL_SECRET` | Strong random secret | Authenticates QA Runner daemon calls (`x-valkyrie-qa-key`). |
| `ALLOWED_ORIGINS` | `http://localhost:3000` | Comma-separated CORS / OAuth redirect origins. |
| `NEXT_PUBLIC_ORCHESTRATOR_URL` | `http://localhost:4000` | Orchestrator URL used by the Next.js web app. |
| `GEMINI_API_KEY` / `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` | Optional | Provider API keys (can also be configured & encrypted in `/admin`). |
| `OLLAMA_IP` | `http://127.0.0.1:11434` | Local Ollama inference endpoint. |
| `GITHUB_TOKEN` | Optional | Enables remote Git pushes and Pull Request creation. |
| `GITHUB_PR_WORKFLOW` | `false` | When `true`, pushes to `valkyrie/<projectId>` branches and opens PRs after QA passes. |
| `ENABLE_MODEL_ROUTING` | `true` | Routes lightweight documentation tasks to fast/low-cost model tiers. |
| `ALLOW_LOCAL_CODE_EXECUTION` | `false` | Keeps generated test execution isolated in the QA Runner container by default. |

---

## 3. Sync Database Schema & Run Locally

```bash
# Generate Prisma client and push schema
npm run db:generate -w @valkyrie/db
npm run db:push -w @valkyrie/db

# Start both Orchestrator (port 4000) and Web Dashboard (port 3000)
npm run dev
```

- **Web Dashboard**: `http://localhost:3000`
- **Orchestrator API**: `http://localhost:4000`

---

## 4. Build & Run Tests

```bash
npm run build
npm test
```

---

## 5. Run with Docker Compose

Launch the Orchestrator, Web Dashboard, and QA Runner together:

```bash
docker compose up -d
```

Or build individual non-root containers (`linux/amd64`):

```bash
docker build --platform linux/amd64 -f Dockerfile.backend -t valkyrie-orchestrator:latest .
docker build --platform linux/amd64 -f Dockerfile.web -t valkyrie-web:latest .
docker build --platform linux/amd64 -f apps/qa-runner/Dockerfile -t valkyrie-qa-runner:latest .
```

For production cloud hosting (Vercel + Render/Railway/AWS + PostgreSQL), continue to the **[Production Deployment Guide](vercel_deployment.md)**.
