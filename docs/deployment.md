# Deploying Valkyrie 100% on Vercel

Valkyrie v2 is engineered from the ground up as a single unified Next.js 16 application with zero persistent disk requirements, zero in-memory cross-request state, and zero external containers.

## 1. Provision PostgreSQL
Provision a managed PostgreSQL database from the **Vercel Marketplace** (**Neon**, **Supabase**, or **Prisma Postgres**) and copy its pooled connection string to `DATABASE_URL`.

Push the Prisma schema once:
```bash
DATABASE_URL="postgresql://..." npx prisma db push
```

## 2. Configure Vercel Project Settings
Import this repository on branch `rewrite/vercel-native` into Vercel:
- **Framework Preset**: `Next.js`
- **Build Command**: `npm run build` (runs `prisma generate && next build`)
- **Fluid Compute**: Enabled via `vercel.json` (`"fluid": true`)

## 3. Environment Variables

| Variable | Required | Description |
| :--- | :---: | :--- |
| `DATABASE_URL` | Yes | PostgreSQL connection string (Neon / Supabase / Prisma Postgres). |
| `JWT_SECRET` | Yes | Strong 64-character random string for signing `HttpOnly` session cookies. |
| `VALKYRIE_ENCRYPTION_KEY` | Yes | Strong 64-character passphrase for AES-256-GCM encryption of stored LLM/GitHub keys. |
| `ADMIN_EMAIL` | Optional | Initial seeded admin email (default `admin@valkyrie.app`). |
| `ADMIN_PASSWORD` | Optional | Initial seeded admin password (default `valkyrie-admin` — change immediately). |
| `ENABLE_QUICK_LOGIN` | Optional | Set `false` in strict enterprise production to require email & password only. |
| `ANTHROPIC_API_KEY` / `GEMINI_API_KEY` / `OPENAI_API_KEY` | Optional | Can be set via env vars or encrypted in the database from `/admin`. |
| `GITHUB_TOKEN` | Optional | GitHub PAT (`repo` scope) for branch push & PR creation via GitHub Git Data API. |
| `VERCEL_SANDBOX_ENABLED` | Optional | Set `true` (or toggle in `/admin`) to run isolated `@vercel/sandbox` microVM build/test checks. |

## 4. Enable Optional Vercel Sandbox Verification
When deployed on Vercel, `@vercel/sandbox` authenticates automatically via Vercel OIDC tokens. Toggle **Enable Vercel Sandbox Live Build & Test Verification** in `/admin` (or set `VERCEL_SANDBOX_ENABLED=true`) to run isolated Firecracker microVM builds and unit tests during each generation and iteration.
