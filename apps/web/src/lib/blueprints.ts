export interface StarterBlueprint {
  id: string;
  title: string;
  subtitle: string;
  projectName: string;
  language: string;
  cloud: string;
  dbPlatform: string;
  projectScope: "small" | "medium" | "large";
  description: string;
}

export const STARTER_BLUEPRINTS: StarterBlueprint[] = [
  {
    id: "go-fiber-api",
    title: "Go Fiber REST API",
    subtitle: "High-throughput service + PostgreSQL",
    projectName: "Billing Ledger Service",
    language: "go",
    cloud: "aws",
    dbPlatform: "postgresql",
    projectScope: "medium",
    description:
      "Production Go Fiber REST API for multi-tenant invoicing and ledger entries. Include JWT bearer authentication middleware, parameterized PostgreSQL repository layer, idempotency keys on POST /v1/invoices, structured JSON logging, /healthz & /readyz probes, and comprehensive unit tests."
  },
  {
    id: "ts-nextjs-saas",
    title: "TypeScript SaaS API",
    subtitle: "Node/TS service + RBAC + Postgres",
    projectName: "Workspace Portal API",
    language: "typescript",
    cloud: "aws",
    dbPlatform: "postgresql",
    projectScope: "medium",
    description:
      "TypeScript REST API for a multi-tenant workspace portal with RBAC (admin, member, viewer), strict request schema validation, rate limiting, audit log endpoints, PostgreSQL persistence, and full Vitest unit & integration test coverage."
  },
  {
    id: "py-fastapi-worker",
    title: "Python FastAPI Service",
    subtitle: "Async FastAPI + Redis queue",
    projectName: "Document Intelligence API",
    language: "python",
    cloud: "gcp",
    dbPlatform: "redis",
    projectScope: "small",
    description:
      "FastAPI async microservice for submitting, tracking, and retrieving document extraction jobs. Use Pydantic v2 models, Redis-backed job state tracking with TTL, API key auth dependency, OpenAPI docs, and pytest unit tests."
  },
  {
    id: "java-spring-orders",
    title: "Java Spring Boot Core",
    subtitle: "Enterprise Maven + Postgres",
    projectName: "Order Fulfillment Engine",
    language: "java",
    cloud: "onprem",
    dbPlatform: "postgresql",
    projectScope: "large",
    description:
      "Spring Boot 3 / Maven enterprise microservice managing order lifecycle state transitions (CREATED, RESERVED, SHIPPED, CANCELLED) with optimistic locking, PostgreSQL JPA repositories, Spring Security JWT filter, OpenAPI spec, and JUnit 5 tests."
  }
];
