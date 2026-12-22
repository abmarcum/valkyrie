# Deploying Valkyrie on Vercel

Valkyrie v2 runs as a single unified **Next.js 16** application on **Vercel** with **Fluid Compute**, **Vercel Workflow SDK**, and managed **PostgreSQL** — requiring zero external worker containers or persistent disks.

---

## 1. Provision PostgreSQL (Neon, Supabase, or Prisma Postgres)

Provision a free or production PostgreSQL database directly through the **Vercel Marketplace** (e.g. **Neon**):

```bash
vercel link
vercel integration add neon --name valkyrie-db
```

Pull the environment variables locally and push the Prisma schema once (use the unpooled connection string for schema pushes):

```bash
vercel env pull .env.local
set -a && source .env.local && set +a
DATABASE_URL="${DATABASE_URL_UNPOOLED:-$DATABASE_URL}" npx prisma db push
```

---

## 2. Configure Vercel Project Settings

Ensure the Vercel project has the following build settings (already encoded in `vercel.json`):

- **Root Directory**: `.` (repository root)
- **Framework Preset**: `Next.js`
- **Build Command**: `npm run build` (executes `prisma generate && next build`)
- **Node.js Version**: `24.x` (or `22.x`)
- **Fluid Compute**: **Enabled** (`"fluid": true` in `vercel.json`)

---

## 3. Environment Variables

Add required secrets across `production` and `preview` using Vercel CLI 69+:

```bash
# Required core secrets
vercel env add JWT_SECRET -e production,preview --sensitive
vercel env add VALKYRIE_ENCRYPTION_KEY -e production,preview --sensitive
vercel env add ENABLE_QUICK_LOGIN -e production,preview --value "false" --yes

# Initial admin account
vercel env add ADMIN_EMAIL -e production,preview
vercel env add ADMIN_PASSWORD -e production,preview --sensitive

# At least one LLM key (or configure/rotate encrypted keys later inside /admin)
vercel env add ANTHROPIC_API_KEY -e production,preview --sensitive
```

### Complete Reference

| Variable | Required | Description |
| :--- | :---: | :--- |
| `DATABASE_URL` | **Yes** | Pooled PostgreSQL connection string (Neon / Supabase / Prisma Postgres). |
| `JWT_SECRET` | **Yes** | 64-char random hex secret for HS256 `HttpOnly` session cookies. |
| `VALKYRIE_ENCRYPTION_KEY` | **Yes** | 64-char random hex secret for AES-256-GCM database vault encryption. |
| `ADMIN_EMAIL` | Recommended | Seeded admin login email (default `admin@valkyrie.app`). |
| `ADMIN_PASSWORD` | Recommended | Seeded admin password (required in production when quick login is disabled). |
| `ENABLE_QUICK_LOGIN` | Recommended | Set `false` in production to disable one-click demo login. |
| `ENABLE_MODEL_ROUTING` | Optional | Default `true`. Routes personas across 3 tiers (`reasoning` / `coding` / `fast`). |
| `ANTHROPIC_API_KEY` | Optional* | Anthropic API key (supports `claude-opus-5-6`, `claude-sonnet-5-6`, `claude-haiku-5-5`). |
| `GEMINI_API_KEY` | Optional* | Google Gemini API key (supports `gemini-4-carbon`, `gemini-4-neon`, `gemini-3.8-flash`). |
| `OPENAI_API_KEY` | Optional* | OpenAI API key (supports `gpt-6.3-astra`, `gpt-6.2-sol`, `gpt-6-luna`). |
| `GITHUB_TOKEN` | Optional | GitHub PAT (`repo` scope) for brownfield import & PR creation. Can also be set in `/admin`. |
| `GITHUB_WEBHOOK_SECRET` | Optional | Shared HMAC-SHA256 secret for `/api/webhooks/github`. Can also be set in `/admin`. |
| `VERCEL_DEPLOY_TOKEN` | Optional | Vercel API token for One-Click Preview Deployments. Can also be set in `/admin`. |
| `VERCEL_TEAM_ID` | Optional | Optional Vercel team slug/ID for Preview Deployments. |
| `VERCEL_SANDBOX_ENABLED` | Optional | Set `true` (or toggle in `/admin`) to run isolated `@vercel/sandbox` microVM build/test checks. |
| `UPSTASH_REDIS_REST_URL` | Optional | Upstash Redis REST URL for distributed multi-instance rate limiting. |
| `UPSTASH_REDIS_REST_TOKEN` | Optional | Upstash Redis REST token. |
| `OIDC_ISSUER_URL` | Optional | Enterprise OIDC issuer URL (Okta, Entra ID, Auth0, Google Workspace). |
| `OIDC_CLIENT_ID` | Optional | OIDC client ID. |
| `OIDC_CLIENT_SECRET` | Optional | OIDC client secret. |
| `OIDC_ALLOWED_DOMAINS` | Optional | Comma-separated email domains allowed to sign in via OIDC (e.g., `acme.com`). |

*\*At least one LLM provider key must be configured via environment variables or inside `/admin`.*

---

## 4. Optional Integrations

### Vercel Sandbox Live QA (`@vercel/sandbox`)
When deployed on Vercel, `@vercel/sandbox` authenticates automatically using Vercel OIDC tokens. Enable **Vercel Sandbox Live Build & Test Verification** in `/admin` (or set `VERCEL_SANDBOX_ENABLED=true`) to compile and run unit/red-team tests inside isolated Firecracker microVMs.

### GitHub Webhook Auto-Fix
In your GitHub repository **Settings → Webhooks**:
- **Payload URL**: `https://<your-domain>/api/webhooks/github`
- **Content type**: `application/json`
- **Secret**: Same value as `GITHUB_WEBHOOK_SECRET` (or `/admin` Vault)
- **Events**: `Issue comments` and `Check suites`

Once connected, commenting `@valkyrie <instruction>` on a Valkyrie PR (by a repo Owner/Member/Collaborator) automatically runs a surgical iteration and pushes an updated commit.

---

## 5. Local Development

```bash
cp .env.example .env.local
npm install
npm run db:generate && npm run db:push
npm run dev                  # http://localhost:3000
```

Run checks before committing:

```bash
npm run typecheck            # TypeScript strict check
npm test                     # Vitest unit test suite (26 tests)
npm run build                # Prisma generate + Workflow compile + Next.js build
```
