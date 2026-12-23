import path from "path";
import { runAllQualityGates, type QualityGatesReport } from "./quality-gates";

export interface SecurityFinding {
  file: string;
  line: number;
  severity: "high" | "medium";
  rule: string;
  message: string;
}

export interface VerificationScorecard {
  overallStatus: "pass" | "warn" | "fail" | "pending";
  security: {
    status: "pass" | "warn" | "fail";
    highCount: number;
    mediumCount: number;
    findings: SecurityFinding[];
  };
  build: {
    status: "pass" | "fail" | "pending";
    summary: string;
  };
  tests: {
    status: "pass" | "fail" | "pending";
    summary: string;
  };
  smoke?: {
    status: "pass" | "fail" | "pending" | "skipped";
    summary: string;
    endpoint?: string;
    statusCode?: number;
  };
  quality?: QualityGatesReport;
  updatedAt: string;
}

export interface BudgetCheckResult {
  allowed: boolean;
  reason?: string;
  remainingRunUsd?: number;
  remainingTenantUsd?: number;
}

interface StaticSecurityRule {
  id: string;
  severity: "high" | "medium";
  pattern: RegExp;
  message: string;
  ignoreTestFiles?: boolean;
}

const STATIC_SECURITY_RULES: StaticSecurityRule[] = [
  {
    id: "HARDCODED_SECRET",
    severity: "high",
    pattern:
      /(?:api[_-]?key|secret[_-]?key|password|private[_-]?key|token)\s*[:=]\s*["'](?:sk-(?:ant-)?[A-Za-z0-9_-]{12,}|sk_live_[A-Za-z0-9]{12,}|AIza[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16})["']/i,
    message: "Hardcoded credential or cloud/API secret literal detected.",
  },
  {
    id: "XSS_DANGEROUS_HTML",
    severity: "high",
    pattern: /dangerouslySetInnerHTML\s*=|innerHTML\s*=/,
    message: "Direct raw HTML injection sink detected; prefer safe DOM/React escaping.",
  },
  {
    id: "CODE_INJECTION_EVAL",
    severity: "high",
    pattern: /\beval\s*\(|new\s+Function\s*\(/,
    message: "Dynamic code evaluation (eval / new Function) detected.",
  },
  {
    id: "SHELL_INJECTION",
    severity: "high",
    pattern:
      /(?:child_process.*exec\s*\(\s*`|os\.system\s*\(\s*f["']|subprocess\.(?:run|Popen|call)\s*\([^)]*shell\s*=\s*True)/,
    message: "Potential command injection via shell interpolation or shell=True.",
  },
  {
    id: "SQL_INJECTION_FORMAT",
    severity: "high",
    pattern: /(?:SELECT|INSERT|UPDATE|DELETE)\b[^;\n]*(?:\$\{|\+\s*\w+|%\s*\(|f["'][^"']*\{)/i,
    message: "Potential SQL injection via string interpolation instead of parameterized queries.",
    ignoreTestFiles: true,
  },
  {
    id: "INSECURE_TLS",
    severity: "high",
    pattern: /InsecureSkipVerify\s*:\s*true|NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*["']?0["']?|verify\s*=\s*False/,
    message: "TLS certificate verification is disabled.",
  },
  {
    id: "WEAK_HASH_PASSWORD",
    severity: "medium",
    pattern: /(?:md5|sha1)\s*\([^)]*password/i,
    message: "Weak hash algorithm (MD5/SHA1) used with password data; use scrypt/argon2/bcrypt.",
  },
  {
    id: "INSECURE_DESERIALIZATION",
    severity: "high",
    pattern: /\b(?:pickle|marshal)\s*\.\s*loads?\s*\(|\byaml\.load\s*\((?![^)]*SafeLoader)/,
    message: "Unsafe deserialization detected (pickle/marshal/yaml.load without SafeLoader).",
  },
  {
    id: "GO_SHELL_COMMAND",
    severity: "high",
    pattern: /exec\.Command\s*\(\s*["'](?:\/bin\/)?(?:sh|bash|zsh)["']\s*,\s*["']-c["']/,
    message: "Shell command execution via exec.Command('sh', '-c', ...) detected; pass args directly.",
  },
  {
    id: "HARDCODED_JWT_SECRET",
    severity: "high",
    pattern: /\b(?:JWT_SECRET|jwtSecret)\s*[:=]\s*["'][^"']{6,}["']/,
    message: "Hardcoded JWT signing secret detected; load secrets from environment variables.",
    ignoreTestFiles: true,
  },
  {
    id: "CORS_WILDCARD_CREDENTIALS",
    severity: "high",
    pattern: /origin\s*:\s*["']\*["'][^}\n]*credentials\s*:\s*true|credentials\s*:\s*true[^}\n]*origin\s*:\s*["']\*["']/,
    message: "Wildcard CORS origin '*' combined with credentials:true allows cross-site credential theft.",
  },
  {
    id: "WEAK_RANDOM_SECRET",
    severity: "medium",
    pattern: /(?:token|secret|password|sessionId|apiKey)\s*[:=][^;\n]*Math\.random\s*\(/i,
    message: "Non-cryptographic Math.random() used for security-sensitive value; use crypto.randomBytes.",
    ignoreTestFiles: true,
  },
];

const CODE_EXTS = new Set([
  ".go", ".ts", ".tsx", ".js", ".jsx", ".py", ".java", ".cs", ".cpp", ".c", ".rb", ".php",
]);

/**
 * Pure in-memory deterministic OWASP static scanner across virtual workspace files.
 */
export function runStaticSecurityScan(
  files: Array<{ path: string; content: string }>
): SecurityFinding[] {
  const findings: SecurityFinding[] = [];

  for (const f of files) {
    if (f.path.startsWith("docs/")) continue;
    const ext = path.posix.extname(f.path).toLowerCase();
    if (!CODE_EXTS.has(ext)) continue;

    const isTestFile = f.path.toLowerCase().includes("test") || f.path.toLowerCase().includes("spec");
    const lines = f.content.split(/\r?\n/);

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      for (const rule of STATIC_SECURITY_RULES) {
        if (rule.ignoreTestFiles && isTestFile) continue;
        if (rule.pattern.test(line)) {
          findings.push({
            file: f.path,
            line: i + 1,
            severity: rule.severity,
            rule: rule.id,
            message: rule.message,
          });
        }
      }
    }
  }

  return findings;
}

export function buildVerificationScorecard(
  files: Array<{ path: string; content: string }>,
  override?: {
    language?: string;
    buildStatus?: "pass" | "fail" | "pending";
    buildSummary?: string;
    testStatus?: "pass" | "fail" | "pending";
    testSummary?: string;
    smokeStatus?: "pass" | "fail" | "pending" | "skipped";
    smokeSummary?: string;
    smokeEndpoint?: string;
    smokeStatusCode?: number;
  }
): VerificationScorecard {
  const findings = runStaticSecurityScan(files);
  const highCount = findings.filter((f) => f.severity === "high").length;
  const mediumCount = findings.filter((f) => f.severity === "medium").length;
  const quality = runAllQualityGates(files, override?.language || "typescript");

  const securityStatus: "pass" | "warn" | "fail" =
    highCount > 0 ? "fail" : mediumCount > 0 ? "warn" : "pass";

  const buildStatus = override?.buildStatus || "pending";
  const testStatus = override?.testStatus || "pending";
  const smokeStatus = override?.smokeStatus;

  let overallStatus: VerificationScorecard["overallStatus"];
  if (
    securityStatus === "fail" ||
    buildStatus === "fail" ||
    testStatus === "fail" ||
    smokeStatus === "fail" ||
    quality.status === "fail"
  ) {
    overallStatus = "fail";
  } else if (securityStatus === "warn" || quality.status === "warn") {
    overallStatus = "warn";
  } else if (buildStatus === "pass" && testStatus === "pass") {
    overallStatus = "pass";
  } else if (findings.length === 0 && buildStatus === "pending" && testStatus === "pending") {
    overallStatus = "pending";
  } else {
    overallStatus = "warn";
  }

  return {
    overallStatus,
    security: {
      status: securityStatus,
      highCount,
      mediumCount,
      findings: findings.slice(0, 50),
    },
    build: {
      status: buildStatus,
      summary:
        override?.buildSummary ||
        (buildStatus === "pass"
          ? "Build verified in Sandbox"
          : "Enable Sandbox or run CI to verify build"),
    },
    tests: {
      status: testStatus,
      summary:
        override?.testSummary ||
        (testStatus === "pass"
          ? "All automated tests passed in Sandbox"
          : "Enable Sandbox or run CI to execute tests"),
    },
    ...(smokeStatus
      ? {
          smoke: {
            status: smokeStatus,
            summary: override?.smokeSummary || "",
            endpoint: override?.smokeEndpoint,
            statusCode: override?.smokeStatusCode,
          },
        }
      : {}),
    quality,
    updatedAt: new Date().toISOString(),
  };
}

export function checkBudgetGuard(params: {
  currentRunCostUsd: number;
  runBudgetUsd?: number | null;
  tenantMonthlySpendUsd?: number;
  tenantMonthlyBudgetUsd?: number | null;
}): BudgetCheckResult {
  const { currentRunCostUsd, runBudgetUsd, tenantMonthlySpendUsd = 0, tenantMonthlyBudgetUsd } = params;

  if (typeof runBudgetUsd === "number" && runBudgetUsd > 0 && currentRunCostUsd >= runBudgetUsd) {
    return {
      allowed: false,
      reason: `Run cost ($${currentRunCostUsd.toFixed(4)}) reached configured run budget cap ($${runBudgetUsd.toFixed(2)}).`,
      remainingRunUsd: 0,
    };
  }

  if (
    typeof tenantMonthlyBudgetUsd === "number" &&
    tenantMonthlyBudgetUsd > 0 &&
    tenantMonthlySpendUsd >= tenantMonthlyBudgetUsd
  ) {
    return {
      allowed: false,
      reason: `Tenant monthly spend ($${tenantMonthlySpendUsd.toFixed(4)}) reached monthly budget cap ($${tenantMonthlyBudgetUsd.toFixed(2)}).`,
      remainingTenantUsd: 0,
    };
  }

  return {
    allowed: true,
    remainingRunUsd:
      typeof runBudgetUsd === "number" && runBudgetUsd > 0
        ? Math.max(0, Number((runBudgetUsd - currentRunCostUsd).toFixed(4)))
        : undefined,
    remainingTenantUsd:
      typeof tenantMonthlyBudgetUsd === "number" && tenantMonthlyBudgetUsd > 0
        ? Math.max(0, Number((tenantMonthlyBudgetUsd - tenantMonthlySpendUsd).toFixed(4)))
        : undefined,
  };
}
