/**
 * Deterministic, zero-token generators for standard boilerplate files and
 * workload classification so LLM tokens are reserved for high-value logic.
 */

const ENV_PLACEHOLDERS: Array<[RegExp, string]> = [
  [/^PORT$/i, "8080"],
  [/^HOST$/i, "0.0.0.0"],
  [/^NODE_ENV$/i, "development"],
  [/^LOG_LEVEL$/i, "info"],
  [/DATABASE_URL/i, "postgresql://postgres:postgres@localhost:5432/app?sslmode=disable"],
  [/REDIS_URL/i, "redis://localhost:6379/0"],
  [/MONGO/i, "mongodb://localhost:27017/app"],
  [/MYSQL/i, "mysql://root:root@localhost:3306/app"],
  [/JWT|SECRET|KEY|TOKEN|PASSWORD/i, "replace-with-strong-secret"],
  [/URL|URI|ENDPOINT|ORIGIN/i, "https://example.com"],
  [/TIMEOUT|TTL|SECONDS|MS/i, "30"],
  [/MAX_|LIMIT|RATE|POOL|SIZE|CONCURRENCY/i, "100"],
  [/ENABLE_|FEATURE_|DEBUG/i, "false"],
];

function guessPlaceholder(varName: string): string {
  for (const [pattern, value] of ENV_PLACEHOLDERS) {
    if (pattern.test(varName)) return value;
  }
  return "change-me";
}

/**
 * Deterministically creates or appends missing detected environment variables
 * to `.env.example` at zero LLM token cost.
 */
export function buildDeterministicEnvExample(
  detectedVars: string[],
  existingContent?: string
): { content: string; addedVars: string[] } {
  const existing = existingContent || "";
  const existingKeys = new Set<string>();
  for (const line of existing.split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]{1,})\s*=/);
    if (m) existingKeys.add(m[1]);
  }

  const uniqueDetected = Array.from(new Set(detectedVars)).sort();
  const missing = uniqueDetected.filter((v) => !existingKeys.has(v));

  if (existing.trim().length > 0) {
    if (missing.length === 0) {
      return { content: existing, addedVars: [] };
    }
    const appendix = missing.map((v) => `${v}=${guessPlaceholder(v)}`).join("\n");
    return {
      content: `${existing.trimEnd()}\n\n# Auto-detected environment variables\n${appendix}\n`,
      addedVars: missing,
    };
  }

  const vars = uniqueDetected.length > 0 ? uniqueDetected : ["PORT", "DATABASE_URL", "JWT_SECRET"];
  const lines = [
    "# Environment Configuration (auto-generated from workspace source)",
    ...vars.map((v) => `${v}=${guessPlaceholder(v)}`),
    "",
  ];
  return { content: lines.join("\n"), addedVars: vars };
}

/**
 * Deterministically generates `.github/dependabot.yml` for the target language
 * and GitHub Actions without spending LLM tokens.
 */
export function buildDeterministicDependabotYml(language: string): string {
  const lang = (language || "typescript").toLowerCase();
  const ecosystemMap: Record<string, string> = {
    typescript: "npm",
    javascript: "npm",
    go: "gomod",
    python: "pip",
    java: "maven",
    csharp: "nuget",
  };
  const ecosystem = ecosystemMap[lang];

  const blocks: string[] = ["version: 2", "updates:"];
  if (ecosystem) {
    blocks.push(
      `  - package-ecosystem: "${ecosystem}"`,
      `    directory: "/"`,
      `    schedule:`,
      `      interval: "weekly"`,
      `    open-pull-requests-limit: 10`
    );
  }
  blocks.push(
    `  - package-ecosystem: "github-actions"`,
    `    directory: "/"`,
    `    schedule:`,
    `      interval: "weekly"`,
    `    open-pull-requests-limit: 5`,
    ""
  );
  return blocks.join("\n");
}

const UI_KEYWORDS =
  /\b(ui|ux|frontend|front-end|web\s+app|portal|dashboard|react|next\.?js|vue|svelte|angular|tailwind|html|css|browser|screen|page|form|component|admin\s+panel|spa|ssr|mobile\s+app|landing\s+page)\b/i;

const HEADLESS_KEYWORDS =
  /\b(rest\s+api|graphql\s+api|grpc|microservice|backend\s+api|api\s+service|cli\s+tool|worker|daemon|cron|webhook\s+service|headless|sdk|library|invoicing\s+api|ledger\s+api|intelligence\s+api)\b/i;

/**
 * Returns true when the project brief clearly describes a headless backend/API/CLI
 * with no UI requirement, allowing Planning to skip the UI/UX Designer LLM call.
 */
export function isClearlyHeadlessBackend(brief: string): boolean {
  if (!brief) return false;
  if (UI_KEYWORDS.test(brief)) return false;
  return HEADLESS_KEYWORDS.test(brief);
}
