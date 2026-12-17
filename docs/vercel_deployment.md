# Valkyrie Production Deployment Guide (Vercel & Cloud Hosting)

This guide covers deploying Valkyrie to production using a split architecture: **Vercel** (or Docker/K8s) for the Next.js frontend, a **persistent container host** (Render, Railway, AWS ECS/EC2, or Kubernetes) for the Fastify orchestrator and QA runner, and **managed PostgreSQL** (Neon, Supabase, or RDS).

---

## Production Architecture Overview

Because the Orchestrator runs long-lived multi-agent DAG workflows, streams Server-Sent Events (SSE), and manages local workspace sandboxes (`generated/<projectId>/`), it should run on a persistent server or container rather than short-lived serverless functions.

```text
                  ┌──────────────────────┐
                  │   Vercel Hosting     │
                  │  (apps/web Next.js)  │
                  └──────────┬───────────┘
                             │ HTTPS REST + SSE
                             ▼
 ┌────────────────────────────────────────────────────────┐
 │             Persistent Container Host                  │
 │   (apps/orchestrator Fastify 5 + /app/generated vol)   │
 │             Render / Railway / AWS / K8s               │
 └─────────────┬──────────────────────────┬───────────────┘
               │ Prisma Client            │ HTTP + x-valkyrie-qa-key
               ▼                          ▼
     ┌───────────────────┐     ┌─────────────────────────┐
     │ Managed Postgres  │     │  QA Runner Container    │
     │ Neon / RDS / etc. │     │  (apps/qa-runner)       │
     └───────────────────┘     └─────────────────────────┘
```

---

## Step 1: Provision PostgreSQL & Push Schema

[packages/db/prisma/schema.prisma](../packages/db/prisma/schema.prisma) defaults to `postgresql` and includes models for `Tenant` (with `monthlyBudgetUsd`), `User` (with `passwordHash`), `Project` (with `prUrl` and `budgetUsd`), `AgentRun` (with `verificationReport` and `checkpointJson`), and `CodeAnalysisCache`.

1. Provision a PostgreSQL instance on **[Neon](https://neon.tech/)**, **[Supabase](https://supabase.com/)**, or AWS RDS.
2. Set `DATABASE_URL` in your environment:
   ```env
   DATABASE_URL="postgresql://user:password@your-postgres-host:5432/valkyrie?sslmode=require"
   ```
3. Generate the Prisma client and push the schema:
   ```bash
   npm run db:generate -w @valkyrie/db
   npm run db:push -w @valkyrie/db
   ```

---

## Step 2: Deploy the Orchestrator Backend

A production multi-layer, non-root Dockerfile is provided at [Dockerfile.backend](../Dockerfile.backend):

```bash
# Build for linux/amd64 (important when building from Apple Silicon)
docker build --platform linux/amd64 -t valkyrie-orchestrator:latest -f Dockerfile.backend .
```

### Push to a Container Registry
- **GitHub Container Registry (GHCR)**:
  ```bash
  echo "$GHCR_PAT" | docker login ghcr.io -u <your-org> --password-stdin
  docker tag valkyrie-orchestrator:latest ghcr.io/<your-org>/valkyrie-orchestrator:latest
  docker push ghcr.io/<your-org>/valkyrie-orchestrator:latest
  ```
- **Docker Hub**:
  ```bash
  docker tag valkyrie-orchestrator:latest <your-org>/valkyrie-orchestrator:latest
  docker push <your-org>/valkyrie-orchestrator:latest
  ```
- **AWS ECR**:
  ```bash
  aws ecr get-login-password --region <region> | docker login --username AWS --password-stdin <account-id>.dkr.ecr.<region>.amazonaws.com
  docker tag valkyrie-orchestrator:latest <account-id>.dkr.ecr.<region>.amazonaws.com/valkyrie-orchestrator:latest
  docker push <account-id>.dkr.ecr.<region>.amazonaws.com/valkyrie-orchestrator:latest
  ```

### Required & Recommended Backend Environment Variables

| Variable | Required | Description |
| :--- | :---: | :--- |
| `PORT` | Yes | Port to listen on (default `4000`). |
| `NODE_ENV` | Yes | Set to `production` (enables `Secure` cookie flag). |
| `DATABASE_URL` | Yes | PostgreSQL connection string. |
| `JWT_SECRET` | Yes | Strong random secret for signing session JWTs. |
| `VALKYRIE_ENCRYPTION_KEY` | Yes | Strong passphrase for AES-256-GCM encryption of stored LLM API keys. |
| `ORCHESTRATOR_INTERNAL_SECRET` | Yes | Shared secret authenticating QA Runner daemon requests (`x-valkyrie-qa-key`). |
| `ALLOWED_ORIGINS` | Yes | Comma-separated allowed frontend origins (e.g. `https://valkyrie.yourdomain.com`). |
| `GEMINI_API_KEY` / `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` | Optional | Provider API keys (alternatively configured & encrypted in `/admin`). |
| `GITHUB_TOKEN` | Optional | GitHub PAT or GitHub App credentials for remote pushes and PR creation. |
| `GITHUB_PR_WORKFLOW` | Optional | Set `true` to push to `valkyrie/<projectId>` branches and open PRs automatically after QA passes. |
| `ALLOW_LOCAL_CODE_EXECUTION` | Recommended `false` | Keeps untrusted generated test execution isolated inside the QA Runner container. |

Mount a persistent volume at `/app/generated` so generated workspaces, `.valkyrie/checkpoint.json` checkpoints, and `.valkyrie/history.json` diff logs survive container restarts.

---

## Step 3: Deploy the Next.js Frontend to Vercel

1. Connect your repository to **[Vercel](https://vercel.com/)**.
2. Configure **Project Settings**:
   - **Framework Preset**: `Next.js`
   - **Root Directory**: `apps/web`
   - **Install Command**: `cd ../.. && npm ci`
   - **Build Command**: `cd ../.. && npm run build --workspace=web`
3. Add the environment variable:
   - `NEXT_PUBLIC_ORCHESTRATOR_URL`: HTTPS URL of your hosted Orchestrator (e.g. `https://valkyrie-api.yourdomain.com`).
4. Ensure `ALLOWED_ORIGINS` on the Orchestrator includes your Vercel domain so CORS and `HttpOnly` session cookies work properly.
5. Click **Deploy**.

---

## Step 4: Deploy the Isolated QA Runner Daemon

Build and run the multi-language QA Runner container pointing at your production orchestrator:

```bash
docker build --platform linux/amd64 -f apps/qa-runner/Dockerfile -t valkyrie-qa-runner:latest .

docker run -d \
  --name valkyrie-qa-runner \
  --restart unless-stopped \
  -e ORCHESTRATOR_URL=https://valkyrie-api.yourdomain.com \
  -e ORCHESTRATOR_INTERNAL_SECRET="$ORCHESTRATOR_INTERNAL_SECRET" \
  valkyrie-qa-runner:latest
```

---

## Step 5: Verify & Harden

1. Sign in as an admin, open `/admin`, verify **AES-256-GCM Encrypted Vault** is active, configure your primary model + failover chain, and set a **Default Per-Run Spend Budget Cap (USD)**.
2. Set monthly spend budgets on tenant companies and provision team members with explicit RBAC roles (`admin`, `developer`, `user`, `viewer`).
3. See **[Security & Governance Model](security.md)** for the full production hardening checklist.
