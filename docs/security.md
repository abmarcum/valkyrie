# Valkyrie Security & Governance Model

This document summarizes the authentication, encryption, sandboxing, static analysis, and runtime defenses built into Valkyrie.

---

## 1. Authentication, Session Handling & RBAC

- **Dual Sign-In Modes**:
  - **Email & Password (`POST /api/auth/login`)**: Verifies passwords using Node's built-in `crypto.scryptSync` with per-user 16-byte random salts and `crypto.timingSafeEqual` (`scrypt:v1:<salt>:<hash>`). Users can set or rotate passwords via `POST /api/auth/set-password`, and admins can optionally assign an initial password during user provisioning.
  - **OAuth 2.0 SSO (`/oauth/authorize` & `/oauth/token`)**: Uses CSRF `state` nonces, `validateRedirectUri` origin allowlisting, and short-lived expiring authorization codes (5-minute TTL, bounded map size).
- **Session Transport**: Both login paths issue a signed JWT and set an `HttpOnly; SameSite=Lax` cookie (`valkyrie_session`, with `Secure` enabled in production). `authMiddleware` accepts `Authorization: Bearer`, the `valkyrie_session` cookie, or `?token=` (for browser `EventSource` SSE streams). `POST /api/auth/logout` clears the session cookie.
- **Database-Backed RBAC**: Roles (`admin`, `developer`, `user`, `viewer`, `sre`, `qa`) are stored in PostgreSQL and enforced server-side via `requireRole([...])` with strict tenant scoping (`tenantId`). New self-provisioned OAuth accounts always default to `developer` (never inferred from username substrings). Admins cannot delete their own active account.

---

## 2. Secrets Encryption at Rest

- Provider API keys (`googleApiKey`, `anthropicApiKey`, `openaiApiKey`) saved via `/api/admin/settings` are encrypted with **AES-256-GCM** (`enc:v1:<iv>:<authTag>:<ciphertext>`) using a 256-bit key derived via `scryptSync` from `VALKYRIE_ENCRYPTION_KEY` (falling back to `JWT_SECRET`).
- `settings.json` is written with file mode `0600`.
- `GET /api/admin/settings` returns only masked key previews (`maskApiKey`) plus boolean `has*ApiKey` indicators; leaving a password field blank on save preserves the existing encrypted key.
- Git push and repo clone credentials are **never** written to `.git/config`; they are passed transiently via `-c http.extraHeader=Authorization: Basic ...` and stripped from any error logs.

---

## 3. Workspace Path, Symlink & Archive Safety

- **Strict Project ID Validation**: `isValidProjectId` restricts IDs to `^[a-zA-Z0-9_-]{1,128}$`.
- **Symlink-Safe Path Resolution**: `resolveSafePathNoSymlink` verifies canonical paths via `fs.realpathSync` across existing directory prefixes to prevent directory traversal (`../`) and symlink escapes out of `generated/<projectId>/`.
- **Internal Directory Protection**: `.git/` and `.valkyrie/` internal directories are blocked from file read/write APIs, sandbox tools, ZIP exports, and Git commits.
- **ZIP Export Guards**: `GET /api/projects/:id/download` rejects symlinks, skips `..` paths, and enforces a 1,000-file and 50 MB uncompressed cap.

---

## 4. Sandboxed Execution & Static OWASP Scanning

- **Environment Stripping**: `buildSafeCheckEnv` strips all LLM API keys, GitHub credentials, `DATABASE_URL`, `JWT_SECRET`, `ORCHESTRATOR_INTERNAL_SECRET`, and AWS secrets before spawning compiler/test child processes.
- **Host Execution Deferral**: By default (`ALLOW_LOCAL_CODE_EXECUTION` unset), untrusted generated test suites are deferred to the isolated containerized `qa-runner` rather than executed on the orchestrator host.
- **Static OWASP Scanner (`runStaticSecurityScan`)**: Scans generated source files deterministically for 10 high/medium vulnerability classes:
  - Hardcoded API/cloud secrets & hardcoded JWT secrets
  - `dangerouslySetInnerHTML` / `innerHTML` XSS sinks
  - `eval()` / `new Function()` dynamic code injection
  - Shell interpolation / `shell=True` / Go `exec.Command("sh", "-c", ...)`
  - SQL string interpolation/concatenation
  - Disabled TLS verification (`InsecureSkipVerify`, `NODE_TLS_REJECT_UNAUTHORIZED=0`, `verify=False`)
  - Weak password hashing (MD5/SHA1)
  - Unsafe Python deserialization (`pickle`, `marshal`, `yaml.load` without `SafeLoader`)
- **Non-Root Containers**: `Dockerfile.backend`, `Dockerfile.web`, and `apps/qa-runner/Dockerfile` all execute under non-root users.

---

## 5. Network, SSRF, XSS & Cost Protections

- **SSRF Defense**: `validateOllamaUrl` blocks cloud metadata endpoints (`169.254.169.254`, `metadata.google.internal`, `fd00:ec2::254`). `isValidImportRepoUrl` restricts brownfield repo imports to public/enterprise HTTPS URLs, blocking loopback and RFC 1918 private IP ranges.
- **Zero `dangerouslySetInnerHTML`**: The web UI renders Markdown via safe React element trees (`SimpleMarkdownView`) and validates all external URLs via `sanitizeExternalUrl` / `sanitizeMarkdownHref`.
- **Rate Limiting & Concurrency Locks**: Sliding-window rate limiters protect auth (`30 req/min`) and expensive pipeline/LLM endpoints (`20 req/min`), while `activeProjectExecutions` prevents overlapping runs from corrupting a workspace.
- **Daemon Authentication**: Internal QA Runner endpoints require `x-valkyrie-qa-key` matched via constant-time `safeCompareSecret` against `ORCHESTRATOR_INTERNAL_SECRET`.
- **Spend Budget Guards**: Per-run and per-tenant monthly USD caps prevent runaway multi-agent loops from incurring unexpected LLM spend.

---

## Production Hardening Checklist

Before exposing Valkyrie on a public network:
1. Set strong unique values for `JWT_SECRET`, `VALKYRIE_ENCRYPTION_KEY`, and `ORCHESTRATOR_INTERNAL_SECRET`.
2. Set `ALLOWED_ORIGINS` to your exact frontend HTTPS origin(s).
3. Leave `ALLOW_LOCAL_CODE_EXECUTION=false` so untrusted code only executes inside the containerized `qa-runner`.
4. Provision admin/team accounts with passwords (or place behind your corporate OIDC/SSO proxy) and set default per-run and per-tenant monthly USD budgets in `/admin`.
