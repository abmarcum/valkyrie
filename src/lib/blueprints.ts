import type { EnterpriseArchitectureInput } from "./personas";

export interface StarterBlueprint {
  id: string;
  mode: "prompt" | "enterprise_architecture";
  title: string;
  subtitle: string;
  projectName: string;
  language: string;
  cloud: string;
  dbPlatform: string;
  projectScope: "small" | "medium" | "large";
  description: string;
  architectureInput?: EnterpriseArchitectureInput;
}

export const STARTER_BLUEPRINTS: StarterBlueprint[] = [
  {
    id: "ts-enterprise-saas",
    mode: "prompt",
    title: "TypeScript Enterprise SaaS API",
    subtitle: "Multi-tenant RBAC + Postgres + Audit Log",
    projectName: "Workspace Control Plane",
    language: "typescript",
    cloud: "vercel",
    dbPlatform: "postgresql",
    projectScope: "medium",
    description:
      "Production TypeScript REST API for a multi-tenant enterprise workspace control plane with JWT & RBAC (admin, member, viewer), strict Zod schema validation, per-tenant rate limiting, immutable audit log endpoints, PostgreSQL persistence, /healthz & /readyz probes, and Vitest test coverage.",
  },
  {
    id: "go-billing-ledger",
    mode: "prompt",
    title: "Go High-Throughput Ledger",
    subtitle: "Double-entry invoicing + Idempotency + PG",
    projectName: "Billing Ledger Service",
    language: "go",
    cloud: "aws",
    dbPlatform: "postgresql",
    projectScope: "medium",
    description:
      "Production Go HTTP service for multi-tenant double-entry invoicing and ledger postings. Include JWT bearer auth middleware, parameterized PostgreSQL repository layer, idempotency keys on POST /v1/invoices, structured slog JSON logging, /healthz & /readyz probes, and table-driven unit tests.",
  },
  {
    id: "py-doc-intel",
    mode: "prompt",
    title: "Python FastAPI Intelligence",
    subtitle: "Async FastAPI + Pydantic v2 + Redis",
    projectName: "Document Intelligence API",
    language: "python",
    cloud: "gcp",
    dbPlatform: "redis",
    projectScope: "small",
    description:
      "FastAPI async microservice for submitting, tracking, and retrieving document extraction pipelines. Use Pydantic v2 models, Redis-backed job state tracking with TTL, API key auth dependency, OpenAPI 3.1 docs, and pytest/unittest coverage.",
  },
  {
    id: "ea-fintech-core",
    mode: "enterprise_architecture",
    title: "FinTech Core Banking EA",
    subtitle: "PCI-DSS + SOC2 + Hexagonal Architecture",
    projectName: "Core Treasury Engine",
    language: "go",
    cloud: "aws",
    dbPlatform: "postgresql",
    projectScope: "large",
    description:
      "Enterprise treasury and settlement platform managing multi-currency accounts, real-time hold/capture ledger movements, reconciliation webhooks, and compliance reporting.",
    architectureInput: {
      systemName: "Core Treasury & Settlement Platform",
      businessDomain: "Enterprise Financial Services / Treasury Operations",
      architectureStyle: "hexagonal",
      boundedContexts:
        "Accounts & Balances, Double-Entry Ledger, Settlement Orchestrator, Compliance & Audit Trail",
      complianceFrameworks: ["SOC2", "PCI-DSS", "ISO27001"],
      authStrategy: "OAuth 2.0 / OIDC JWT with fine-grained RBAC + idempotent signed webhooks (HMAC-SHA256)",
      slaTargets: "99.99% availability, p99 write latency < 120ms, RPO < 1 min, RTO < 15 min, zero duplicate postings",
      integrationPatterns: "Versioned REST /v1 APIs (OpenAPI 3.1), transactional outbox event publishing, dead-letter retry queues",
      dataGovernance: "Strict tenant_id isolation on all queries, immutable append-only ledger rows, PII field masking in logs",
    },
  },
  {
    id: "ea-healthcare-platform",
    mode: "enterprise_architecture",
    title: "Healthcare Care-Coord EA",
    subtitle: "HIPAA + Zero-Trust + Java Spring Boot",
    projectName: "Clinical Care Hub",
    language: "java",
    cloud: "azure",
    dbPlatform: "postgresql",
    projectScope: "large",
    description:
      "Enterprise clinical care coordination service managing patient care plans, referral workflows, clinician task assignments, and HIPAA-compliant audit access trails.",
    architectureInput: {
      systemName: "Clinical Care Coordination Hub",
      businessDomain: "Healthcare / Clinical Operations",
      architectureStyle: "modular_monolith",
      boundedContexts: "Patient Registry (FHIR-aligned), Care Plans, Referral Routing, Audit & Consent Ledger",
      complianceFrameworks: ["HIPAA", "SOC2"],
      authStrategy: "OIDC JWT + ABAC clinician-patient relationship verification + mandatory MFA claims",
      slaTargets: "99.95% uptime, p99 API latency < 200ms, full immutable PHI access audit trail",
      integrationPatterns: "FHIR-inspired REST JSON endpoints, async notification webhooks, HL7/FHIR export adapters",
      dataGovernance: "Zero PHI in application logs, envelope encryption for sensitive fields, strict tenant & facility scoping",
    },
  },
];
