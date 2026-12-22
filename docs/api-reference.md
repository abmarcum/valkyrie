# REST API & CLI Automation Reference

Valkyrie exposes a full JSON REST API suitable for CI/CD pipelines, developer portals, and CLI automation.

## Authentication

All protected endpoints accept either:
- **Browser Session Cookie** (`valkyrie_session`, issued by `/api/auth/login` or `/api/auth/oidc/callback`), or
- **API Bearer Token** (minted in `/admin` → **CLI / CI API Tokens**):

```bash
export VALKYRIE_URL="https://your-valkyrie-domain.vercel.app"
export VALKYRIE_TOKEN="vk_live_..."

curl -H "Authorization: Bearer $VALKYRIE_TOKEN" \
  "$VALKYRIE_URL/api/projects"
```

---

## Authentication Endpoints

| Method | Path | Description |
| :--- | :--- | :--- |
| `POST` | `/api/auth/login` | Sign in with `{ email, password }` (or quick-login when enabled). |
| `POST` | `/api/auth/logout` | Clear session cookie. |
| `GET` | `/api/auth/me` | Return current authenticated user & tenant profile. |
| `POST` | `/api/auth/set-password` | Update current user's password. |
| `GET` | `/api/auth/oidc/login` | Start OIDC SSO PKCE login flow. |
| `GET` | `/api/auth/oidc/callback` | Complete OIDC SSO exchange and set session cookie. |

---

## Projects & Durable Workflow Endpoints

| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/projects` | List projects visible to the caller's tenant. |
| `POST` | `/api/projects` | Create a project and start the durable generation workflow (or import a GitHub repo). |
| `GET` | `/api/projects/[id]` | Get full project status, cost metrics, verification scorecard, contract DAG, logs, and file list. |
| `DELETE` | `/api/projects/[id]` | Delete a project and its workspace files/diffs. |
| `GET` | `/api/projects/[id]/file?path=...` | Read a specific generated workspace file. |
| `GET` | `/api/projects/[id]/diffs` | List chronological unified diffs across agent edits. |
| `PUT` | `/api/projects/[id]/contract` | Update the `docs/contract.json` wave DAG while paused at `AWAITING_APPROVAL` or `ACTIVE`. |
| `POST` | `/api/projects/[id]/revise-specs` | Revise planning specs (`{ feedback }`) while paused at `AWAITING_APPROVAL`. |
| `POST` | `/api/projects/[id]/approve` | Resume the durable approval hook (`createHook` → `resumeHook`) and begin synthesis. |
| `POST` | `/api/projects/[id]/cancel` | Request cooperative cancellation of an active workflow run. |
| `POST` | `/api/projects/[id]/resume` | Resume a `FAILED` / `BUDGET_EXCEEDED` / `CANCELLED` project from its last completed wave checkpoint (`{ budgetUsd? }`). |
| `POST` | `/api/projects/[id]/iterate` | Launch a surgical follow-up iteration (`{ instruction, createPr? }`). |
| `POST` | `/api/projects/[id]/verify` | Re-run static OWASP, Quality Gates, and optional Vercel Sandbox verification. |
| `POST` | `/api/projects/[id]/approve-pr` | Record independent peer approval for regulated projects (Two-Person PR Gate). |
| `POST` | `/api/projects/[id]/pr` | Commit all workspace files atomically to GitHub and open/update a Pull Request. |
| `POST` | `/api/projects/[id]/deploy-preview` | Deploy the generated project to a live Vercel Preview URL. |
| `GET` | `/api/projects/[id]/download` | Download the full workspace as a `.zip` archive. |
| `POST` | `/api/parse-document` | Parse uploaded specification files (`.pdf`, `.md`, `.yaml`, `.json`, `.mmd`, `.sql`, `.proto`) for EA mode. |

### Example: Trigger an Autopilot Generation via `curl`

```bash
curl -X POST "$VALKYRIE_URL/api/projects" \
  -H "Authorization: Bearer $VALKYRIE_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Billing Ledger Service",
    "inputMode": "prompt",
    "description": "Multi-tenant invoicing API with JWT RBAC, PostgreSQL, idempotency keys, and unit tests.",
    "programmingLanguage": "go",
    "deployTarget": "aws",
    "dbPlatform": "postgresql",
    "projectScope": "medium",
    "workspaceTopology": "single_service",
    "autopilot": true,
    "budgetUsd": 5.0
  }'
```

---

## Benchmarks & Webhooks

| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/benchmarks` | List A/B model benchmark runs and side-by-side metrics. |
| `POST` | `/api/benchmarks` | Launch a parallel A/B model benchmark (`{ name, language, prompt, modelA, modelB, budgetUsd }`). |
| `POST` | `/api/webhooks/github` | Signed GitHub webhook receiver (`X-Hub-Signature-256`) for `@valkyrie` PR comment fixes and failed CI check auto-remediation. |

---

## Admin Governance Endpoints (`admin` Role Only)

| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` / `POST` | `/api/admin/settings` | Read (masked) or update encrypted LLM keys, 3-tier routing models, budgets, Sandbox toggle, Playbook, and PR gate. |
| `GET` / `PUT` | `/api/admin/personas` | List all 25 personas or save per-persona tier, exact model override, temperature, custom instructions, and enablement. |
| `GET` / `POST` / `DELETE` | `/api/admin/knowledge` | Manage Enterprise Knowledge Base documents (BM25 RAG). |
| `GET` / `POST` / `DELETE` | `/api/admin/tokens` | Mint or revoke `vk_live_...` CLI/CI Bearer tokens. |
| `GET` / `POST` | `/api/admin/tenants` | Manage multi-tenant organizations and monthly USD budgets. |
| `GET` / `POST` / `PATCH` | `/api/admin/users` | Provision users and manage `admin` / `developer` / `viewer` roles. |
| `GET` | `/api/admin/stats` | Aggregated platform project, token, and USD spend telemetry. |
| `GET` | `/api/admin/audit` | Read recent immutable audit log entries. |
