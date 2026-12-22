# Security, Compliance & Enterprise Governance

Valkyrie v2 is built with **fail-closed production defaults** for regulated enterprise teams.

---

## 1. Secrets & Cryptographic Vault

- **AES-256-GCM Secret Vault** (`src/lib/crypto.ts`): All provider API keys (`ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `OPENAI_API_KEY`), GitHub PATs, GitHub webhook secrets, and Vercel deploy tokens stored via `/admin` are encrypted at rest in PostgreSQL using AES-256-GCM with random IVs, authenticated tags, and a cached `scrypt`-derived 256-bit key.
- **Fail-Closed Production Boot**: In `NODE_ENV=production`, `JWT_SECRET` and `VALKYRIE_ENCRYPTION_KEY` must be explicitly configured (strong random secrets); ephemeral fallbacks are strictly forbidden in production.
- **Masked Serialization**: Secrets are never returned in plaintext from `/api/admin/settings` — values are masked (`sk-a••••••••89ab`), and re-saving masked values preserves the existing encrypted ciphertext.

---

## 2. Authentication, SSO & API Tokens

| Mechanism | Details |
| :--- | :--- |
| **Password Auth** | Per-user salted `scrypt` password hashes with constant-time comparison (`crypto.timingSafeEqual`). |
| **Session Cookies** | `HttpOnly`, `SameSite=Lax`, `Secure` (in production) JWT cookies pinned strictly to **HS256** (`alg: none` and asymmetric confusion attacks rejected). |
| **Enterprise OIDC SSO (PKCE)** | `/api/auth/oidc/login` + `/api/auth/oidc/callback` supports Okta, Auth0, Entra ID, and Google Workspace with **S256 PKCE**, timing-safe `state` validation, strict `https://` issuer verification, `email_verified` enforcement, and optional `OIDC_ALLOWED_DOMAINS` allowlist. |
| **Quick Login Control** | Set `ENABLE_QUICK_LOGIN=false` in production to enforce email/password or OIDC SSO only. |
| **Revocable CLI/CI API Tokens** | Admins mint `vk_live_...` tokens from `/admin` (`POST /api/admin/tokens`). Only the SHA-256 hash and short prefix are persisted; tokens support expiration, instant revocation, and `Authorization: Bearer vk_live_...` access across all project endpoints. |

---

## 3. Multi-Tenant RBAC & Approval Controls

- **Tenant Isolation**: Every project, knowledge document, and user belongs to a `Tenant` with configurable monthly USD spend budgets (`Tenant.monthlyBudgetUsd`). Non-admin users can only access projects belonging to their own tenant.
- **Role Hierarchy**:
  - `admin`: Full access to `/admin`, encrypted vault, 3-tier model routing, persona overrides, tenants, users, API tokens, knowledge base, and audit log.
  - `developer`: Create/approve/iterate/resume projects, edit DAG contracts, launch A/B benchmarks, deploy previews, and open PRs within their tenant.
  - `viewer`: Read-only access to tenant projects, files, diagrams, OpenAPI explorer, and diffs.
- **Two-Person PR Approval Gate**: When `requireTwoPersonPr` is enabled in `/admin` (default: `true`), regulated projects (`HIPAA`, `PCI-DSS`, `FedRAMP`) require an independent peer reviewer (`POST /api/projects/[id]/approve-pr`) who is **not** the project creator before `POST /api/projects/[id]/pr` will push to GitHub.
- **Immutable Audit Log**: High-trust administrative and delivery actions (`UPDATE_VAULT_SETTINGS`, `CREATE_API_TOKEN`, `REVOKE_API_TOKEN`, `PEER_APPROVE_PR`, `PUSH_GITHUB_PR`, `DEPLOY_VERCEL_PREVIEW`, etc.) are recorded in PostgreSQL (`AuditLog`) with actor, resource, metadata, IP address, and timestamp.

---

## 4. Request & Webhook Hardening

- **CSRF Protection (`verifySameOrigin`)**: Cookie-authenticated mutations validate `Origin`/`Referer` against the request host; `Authorization: Bearer vk_live_...` requests bypass cookie CSRF cleanly.
- **Distributed Rate Limiting (`src/lib/rate-limit.ts`)**: Protects login, project creation, iteration, webhooks, and document parsing. Uses **Upstash Redis REST** (`UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN`) when configured, with a bounded in-memory sliding-window fallback.
- **GitHub Webhook Verification (`src/app/api/webhooks/github/route.ts`)**:
  - Enforces a 512 KB payload limit and constant-time HMAC-SHA256 (`X-Hub-Signature-256`) validation.
  - Requires `OWNER`, `MEMBER`, or `COLLABORATOR` author association on `@valkyrie` PR comments to prevent untrusted prompt injection.
  - Uses atomic compare-and-swap (CAS) status locking to prevent duplicate concurrent iteration runs.
- **Virtual Path & SVG Sanitization**:
  - `normalizeVirtualPath()` / `isValidFilePath()` block path traversal (`..`), null bytes, and `.git/` writes.
  - `sanitizeSvg()` strips `<script>`, `<foreignObject>`, inline `on*` handlers, and `javascript:` URLs before rendering Mermaid diagrams.
  - Strict Content-Security-Policy and security headers are configured in `next.config.ts`.

---

## 5. Automated Security & Quality Gates

Every generated codebase passes two deterministic, zero-LLM-cost verification engines before delivery:

1. **Static OWASP Security Scanner (`src/lib/codegen/security-scan.ts`)**:
   - Detects hardcoded secrets & API keys (AWS, Anthropic, GitHub, private keys), SQL string interpolation, command injection (`exec`/`eval`), disabled TLS verification, weak random token generation, wildcard CORS with credentials, and insecure cookie flags.
2. **Static Quality Gates (`src/lib/codegen/quality-gates.ts`)**:
   - Scans for `TODO`/`FIXME`/`NotImplemented` stubs, broken relative imports, undeclared dependencies missing from manifests (`package.json`/`go.mod`/`requirements.txt`), undocumented `process.env` / `os.Getenv` / `os.environ` variables missing from `.env.example`, and PRD `FR-*` / `SEC-*` requirement traceability coverage.
3. **Optional Isolated MicroVM Verification (`@vercel/sandbox`)**:
   - Runs real compilation and unit/red-team test suites inside ephemeral Firecracker microVMs on Vercel.
