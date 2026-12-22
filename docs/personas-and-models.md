# 25 Enterprise Personas & 3-Tier Model Routing

Valkyrie orchestrates **25 specialized enterprise personas** across four lifecycle stages (`src/lib/personas.ts`), backed by an automatic **3-tier model router**, per-persona customization, an **Organization Engineering Playbook**, an **Enterprise Knowledge Base (BM25 RAG)**, and a **Model A/B Benchmarking Arena**.

![Valkyrie Admin Console — 3-Tier Model Routing & Persona Tuning](valkyrie-admin-screenshot.jpg)

---

## 3-Tier Model Routing

Rather than sending every step to one expensive flagship model or one cheap model, Valkyrie routes each persona call by its cognitive tier (`reasoning`, `coding`, or `fast`) in `src/lib/codegen/llm.ts`:

| Tier | Anthropic Default | Google Gemini Default | OpenAI Default | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| **`reasoning`** | `claude-opus-5-6` ($4 / $20 MTok) | `gemini-4-carbon` ($2.50 / $15 MTok) | `gpt-6.3-astra` ($5 / $20 MTok) | Architecture, OpenAPI/AsyncAPI contracts, DAG planning, Principal Code Review, Security remediation |
| **`coding`** | `claude-sonnet-5-6` ($2 / $10 MTok) | `gemini-4-neon` ($1.25 / $5 MTok) | `gpt-6.2-sol` ($2.50 / $10 MTok) | High-volume parallel file synthesis, repositories, frontend UI, QA & Red-Team test suites |
| **`fast`** | `claude-haiku-5-5` ($0.10 / $0.50 MTok) | `gemini-3.8-flash` ($0.15 / $0.60 MTok) | `gpt-6-luna` ($0.15 / $0.60 MTok) | IaC/Docker/Terraform/CI, FinOps, compliance matrices, SBOM, migrations, runbooks, documentation |

### Routing Controls & Safeguards

- **Global Tier Overrides**: In `/admin`, configure custom **Coding Tier (Primary)**, **Reasoning Tier**, and **Fast Tier** model IDs (leaving Reasoning or Fast blank automatically uses the provider defaults above).
- **Per-Persona Model Overrides**: Each of the 25 personas can override its `modelTier` (`reasoning` / `coding` / `fast`), set an **Exact Model Override** (e.g., pin `Security Architect` to `claude-fable-5-2`), adjust temperature, append custom instructions, or be disabled.
- **Automatic Retired-Model Self-Healing**: `normalizeModelId()` automatically upgrades retired model identifiers (such as legacy `claude-sonnet-4-5-20250929` or `claude-3-5-haiku-20241022`) to active equivalents so stored settings never fail with `404 model_not_found`.
- **Anthropic `2026-10-21` & Adaptive Thinking Compatibility**: Omits removed sampling parameters (`temperature`) on Anthropic `2026-10-21`, allocates `>= 16384` `max_tokens` headroom for adaptive thinking, and echoes raw signed thinking blocks verbatim across multi-turn tool-calling loops.
- **Multi-Provider Failover**: Configure `fallbackProviders` (e.g., `["google", "openai", "anthropic"]`) to fail over automatically if the primary provider returns errors or rate limits.
- **Model-Aware Cost Accounting**: `calculateLlmCost()` bills every call by its actual `modelUsed` and applies the 10% prompt-cache read discount so per-run and monthly tenant USD caps stay accurate.
- **Disable Routing (Optional)**: Set `ENABLE_MODEL_ROUTING=false` to force all tiers onto the single primary model. A/B Benchmark runs automatically pin each arm (`disableTierRouting: true`) for apples-to-apples comparison.

---

## Complete Catalog of 25 Personas

### 1. Planning & Architecture (9 Personas)

| ID | Persona | Default Tier | Output & Activation |
| :--- | :--- | :---: | :--- |
| `enterprise_architect` | **Enterprise Architect** | `reasoning` | `docs/adr/0001-enterprise-architecture.md` with numbered `INV-*` invariants (auto-activated in EA mode). |
| `product_manager` | **Product Manager** | `reasoning` | `docs/prd.md` with traceable `FR-*`, `NFR-*`, and `SEC-*` requirement IDs. |
| `software_architect` | **Software Architect** | `reasoning` | `docs/architecture.md` (with Mermaid diagrams) and `docs/contract.json` topological DAG. |
| `api_designer` | **API Contract Designer** | `reasoning` | Canonical OpenAPI 3.1 specification (`docs/openapi.yaml`) synthesized before code. |
| `data_architect` | **Data Architect** | `fast`* | `docs/database.md` ERD, indexes, constraints, and multi-tenant isolation (*auto-upgrades to `reasoning` in EA mode). |
| `ui_ux_designer` | **UI/UX Designer** | `fast` | `docs/ui_ux.md` wireframes, design tokens, and interaction states (or `[NO_UI_REQUIRED]`). |
| `security_engineer` | **Security Engineer** | `fast`* | `docs/security_threat_model.md` STRIDE threat model & RBAC matrix (*auto-upgrades to `reasoning` in EA/compliance mode). |
| `event_integration_architect` | **Event & Integration Architect** | `reasoning` | `docs/asyncapi.yaml` AsyncAPI 3.0 event contract (auto-activated for event-driven/Kafka/webhook/outbox workloads). |
| `ai_systems_engineer` | **AI / LLM Systems Engineer** | `reasoning` | `docs/ai_architecture.md` & `evals/cases.json` golden eval dataset (auto-activated for RAG/LLM/vector workloads). |

### 2. Contract-First Code Synthesis (4 Core + Role Routing)

| ID | Persona | Default Tier | Routed Contract Roles |
| :--- | :--- | :---: | :--- |
| `developer_agent` | **Developer Agent** | `coding` | `model`, `service`, `handler`, `config`, `infra`, and surgical follow-up iterations. |
| `db_engineer` | **Database Engineer** | `coding` | `repository` — parameterized SQL, transactions, pooling, and migrations. |
| `frontend_engineer` | **Frontend Engineer** | `coding` | `ui` — accessible, typed components consuming the OpenAPI contract. |
| `qa_engineer` | **QA Engineer** | `coding` | `test` — unit/integration suites + automated Vercel Sandbox build/test repair loop. |

### 3. Review, Security & Governance (6 Personas)

| ID | Persona | Default Tier | Responsibility |
| :--- | :--- | :---: | :--- |
| `code_reviewer` | **Principal Code Reviewer** | `reasoning` | Fixes static quality gate findings (stubs, imports, manifests, env vars, PRD `FR-*` coverage) via DB tool loop. |
| `security_architect` | **Security Architect** | `reasoning` | Remediates OWASP static security findings via DB tool loop and verifies zero remaining high-severity issues. |
| `compliance_auditor` | **Compliance Auditor** | `fast` | Produces `docs/compliance_evidence.md` mapping code controls to `SOC2`, `HIPAA`, `PCI-DSS`, `ISO27001`, `GDPR`, or `FedRAMP`. |
| `supply_chain_auditor` | **Supply-Chain & SBOM Auditor** | `fast` | Audits dependency manifests and publishes `.github/dependabot.yml` + `docs/sbom_policy.md`. |
| `red_team_pentester` | **Red-Team Penetration Tester** | `coding` | Authors adversarial regression tests (`tests/security/...`) probing IDOR, forged JWTs, RBAC bypass, and SQLi/XSS. |
| `a11y_i18n_specialist` | **Accessibility & i18n Specialist** | `fast` | Produces `locales/en.json` and `docs/accessibility_i18n.md` (WCAG 2.2 AA) whenever UI is present. |

### 4. Delivery, Infrastructure & Operations (6 Personas)

| ID | Persona | Default Tier | Artifacts Produced |
| :--- | :--- | :---: | :--- |
| `sre` | **Site Reliability Engineer** | `fast` | `Dockerfile`, `docker-compose.yml`, `deploy/k8s/*.yaml`, `deploy/terraform/main.tf`, `.github/workflows/ci.yml`. |
| `observability_finops` | **Observability & FinOps Architect** | `fast` | `deploy/observability/alerts.yml` (SLO burn-rate alerts) and `docs/finops.md` (cloud cost estimate). |
| `performance_engineer` | **Performance & Load Engineer** | `fast` | `tests/load/k6-smoke.js` and `docs/performance_plan.md` (activated on medium/large scopes). |
| `migration_engineer` | **Data Migration Specialist** | `fast` | Zero-downtime `migrations/0001_init.up.sql`, `0001_init.down.sql`, and `docs/migration_plan.md` (when DB is enabled). |
| `incident_runbook_author` | **Incident Response & Runbook Author** | `fast` | `docs/runbooks/incident-response.md` (rollback, DB recovery, secret rotation, alert triage). |
| `tech_writer` | **Technical Writer** | `fast` | Code-grounded `README.md`, `docs/api.md`, and `.env.example` covering every detected environment variable. |

---

## Organization Playbook & Knowledge Base (BM25 RAG)

Admins can standardize every generated codebase across the organization from `/admin`:

- **Organization Engineering Playbook**: Global mandatory rules (e.g., OpenTelemetry headers, logging conventions, tenant isolation invariants) automatically injected into every persona's system prompt.
- **Enterprise Knowledge Base (`KnowledgeDoc`)**: Store internal golden templates, reference SDKs, architectural RFCs, and security policies tagged by domain. During planning, Valkyrie ranks and retrieves the top matching documents via deterministic **BM25 RAG** (`src/lib/knowledge.ts`) with zero external vector database cost.

---

## Model A/B Benchmarking Arena (`/benchmarks`)

Compare any two providers or models head-to-head on identical prompts in parallel:

![Valkyrie Model A/B Benchmarking Arena](valkyrie-benchmarks-screenshot.jpg)

Each benchmark spawns two isolated workflows with `disableTierRouting: true` and scores both arms side-by-side on:
- **OWASP Security Status** (0 high-severity findings)
- **Deterministic Quality Gates** & **PRD `FR-*` Coverage %**
- **Build & Test Status** (when Vercel Sandbox is enabled)
- **Generated File Count, Total Tokens & Exact USD Cost**
