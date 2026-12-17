# Valkyrie Web Dashboard (`apps/web`)

The Next.js 16 frontend for Valkyrie, styled with an **Apple Modern Light** aesthetic (clean white and `#F5F5F7` surfaces, frosted translucent headers, SF Pro typography, crisp hairline borders, and non-blocking floating toasts & confirmation sheets).

---

## Decoupled API-First Architecture

- **Zero Direct Database Access**: `apps/web` carries no database drivers or credentials; all state, SSE streams, file reads/writes, diff history, and admin telemetry route exclusively through the Fastify Orchestrator API.
- **Centralized Configuration**: Configured via `src/lib/config.ts` using `NEXT_PUBLIC_ORCHESTRATOR_URL` (defaults to `http://localhost:4000`).
- **XSS-Safe Rendering**: Zero `dangerouslySetInnerHTML`; Markdown files render through a safe React AST renderer (`SimpleMarkdownView`) with URL sanitization (`sanitizeExternalUrl` / `sanitizeMarkdownHref`).

---

## Pages & Features

### Sign In (`/login`)
- **Dual Authentication Switcher**:
  - **OAuth 2.0 SSO**: Redirects to `/oauth/authorize` with CSRF `state` nonce validation and `/oauth/callback` token exchange.
  - **Email & Password**: Submits credentials to `POST /api/auth/login` (`scrypt`-verified on the backend, issuing an `HttpOnly; SameSite=Lax` session cookie).

### Builder Dashboard (`/dashboard`)
- **New App vs. Import Repo Switcher**: Switch between greenfield multi-agent generation and brownfield HTTPS Git repository import (`importRepoUrl`).
- **Starter Blueprints** (`src/lib/blueprints.ts`): One-click presets (Go Fiber REST + Postgres, TypeScript SaaS API, Python FastAPI + Redis, Java Spring Boot Core) that prefill language, cloud, DB, scope, and production requirements.
- **Specification Document Upload**: Drag-and-drop `.txt` and `.pdf` specification attachments (parsed server-side via `/api/parse-pdf`, 10 MB limit).
- **Per-Run Spend Budget Cap**: Configure a USD spend limit per project run alongside 6-language selection, source code scope (`small` / `medium` / `large`), database platform, and GitHub App / PAT configuration.
- **Active Pipelines Sidebar**: Search by name/language/cloud and filter by status pills (`All`, `Active`, `Approval`, `Running`, `Failed`), with Apple confirmation sheets (`ConfirmDialog`) for workspace deletion.

### Project Run & Workspace (`/project/[id]/run`)
- **Live Telemetry & Cost Header**: Real-time SSE + visibility-aware REST polling, live cumulative USD spend & token pill, one-click **Download `.zip`**, **Copy Clone**, and **Open PR / View PR** buttons.
- **Verification & Release Scorecard** (`src/components/VerificationScorecard.tsx`): Structured status cards for Static OWASP Security (with expandable findings linked to files), Build Check, QA Test Suite, and GitHub Pull Request link.
- **Categorized Collapsible Workspace File Tree**: Organizes workspace files into *Specs & Contracts*, *Source Code*, *Tests*, and *Infrastructure & Config* with quick file filtering.
- **Visual DAG Wave Preview**: Displays topological synthesis waves, file roles, and dependency edges inside `AWAITING_APPROVAL` and as an expandable card post-approval.
- **Editable Specs & AI Spec Revisions**: Edit any file inline inside the File Viewer modal (**Edit** mode → `PUT /api/projects/:id/file`) or request AI revisions before approving (`POST /api/projects/:id/revise-specs`).
- **Per-File Unified Diff Viewer** (`src/components/DiffViewer.tsx`): Inspect `+`/`-` highlighted diffs across every autonomous Security/QA/Iteration change and manual edit inside the File Viewer modal (**Diffs** tab).
- **Iterate on Workspace**: Prompt bar for completed/imported workspaces (`POST /api/projects/:id/iterate`) to request surgical features or bug fixes with optional automatic GitHub PR creation.
- **Checkpoint & Budget Recovery Banner**: Displays saved wave progress for `INTERRUPTED` or `BUDGET_EXCEEDED` runs with one-click **Resume from Checkpoint** (and optional cap increase).
- **Filterable Live Console**: Filter agent logs by `All`, `Errors & Warnings`, `Tools`, `Developer`, `Security`, or `QA` plus live text search, pause/resume auto-scroll, and copy logs.

### Administration Control Panel (`/admin`)
- Restricted to users with the database-assigned `admin` role.
- **Live Telemetry KPIs**: Displays real aggregated Total Projects, Pipeline Runs, Total Tokens, Estimated Spend (USD), and Active Engine badge from `/api/admin/stats`.
- **Swarm AI Engine & Encrypted Vault**: Select provider/model presets, see `AES-256-GCM Encrypted Vault` status and `Configured` key indicators (blank password inputs preserve stored keys), toggle cross-provider **Automatic Provider Failover Chain**, and configure the **Default Per-Run Spend Budget Cap (USD)**.
- **Company & Monthly Budget Management**: Create tenant companies, inspect per-company projects, and set per-tenant **Monthly Budget Caps (USD)**.
- **User RBAC Provisioning**: Provision users (with optional initial password), edit RBAC roles inline (`PATCH /api/admin/users/:id`), and remove users with confirmation (`DELETE /api/admin/users/:id`).

---

## Role-Based Access Control (RBAC)

Roles are persisted in PostgreSQL and enforced server-side on every endpoint:
- **`viewer`**: Read-only telemetry, file previews, diffs, and downloads; creation, edits, iterations, restarts, cancellations, and admin routes are disabled.
- **`user` / `developer`**: Full project creation, repo import, spec editing, approvals, surgical iterations, PR creation, and deletion within their assigned company tenant.
- **`admin`**: Full platform access across all tenants, global AI engine settings, failover chain, budgets, and user/company management.

---

## Development, Testing & Docker

```bash
# Development server (port 3000)
npm run dev -w web

# Production build & Vitest unit tests
npm run build -w web
npm test -w web

# Build Docker image from monorepo root (non-root user)
docker build -f Dockerfile.web -t valkyrie-web:latest .

docker run -p 3000:3000 \
  -e NEXT_PUBLIC_ORCHESTRATOR_URL=https://valkyrie-api.yourdomain.com \
  valkyrie-web:latest
```

For cloud deployment instructions, see **[Production Deployment Guide](../../docs/vercel_deployment.md)**.
