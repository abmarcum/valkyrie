import { Sandbox } from "@vercel/sandbox";
import { isValidFilePath, normalizeVirtualPath } from "../codegen/path-safety";

export type SmokeTestStatus = "pass" | "fail" | "pending" | "skipped";

export interface SandboxVerificationResult {
  executed: boolean;
  buildPassed: boolean;
  testsPassed: boolean;
  smokeStatus: SmokeTestStatus;
  smokeSummary: string;
  smokeEndpoint?: string;
  smokeStatusCode?: number;
  buildSummary: string;
  testSummary: string;
  logs: string[];
  errors: string[];
}

interface LanguageCommands {
  install?: [string, string[]];
  build: [string, string[]];
  test: [string, string[]];
}

const SMOKE_PORT = 38123;

/**
 * Strips ANSI terminal escape codes so compiler/test errors render cleanly in UI logs and scorecards.
 */
export function stripAnsi(input: string): string {
  if (!input) return "";
  // eslint-disable-next-line no-control-regex
  return input.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "").replace(/\r/g, "");
}

function getCommandsForLanguage(
  language: string,
  files: Array<{ path: string; content: string }>
): LanguageCommands | null {
  const filePaths = new Set(files.map((f) => f.path));
  const lang = language.toLowerCase();

  if (lang === "typescript" || filePaths.has("package.json")) {
    return {
      install: ["npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts"]],
      build: filePaths.has("tsconfig.json") ? ["npx", ["tsc", "--noEmit"]] : ["node", ["-v"]],
      test: ["npm", ["test"]],
    };
  }
  if (lang === "python" || filePaths.has("requirements.txt")) {
    const reqContent =
      (files.find((f) => f.path === "requirements.txt")?.content || "") +
      "\n" +
      (files.find((f) => f.path === "pyproject.toml")?.content || "");
    const usesPytest = /\bpytest\b/i.test(reqContent);
    return {
      install: filePaths.has("requirements.txt")
        ? ["pip", ["install", "-q", "-r", "requirements.txt"]]
        : undefined,
      build: ["python3", ["-m", "compileall", "-q", "."]],
      test: usesPytest
        ? ["python3", ["-m", "pytest", "-q", "--tb=short"]]
        : ["python3", ["-m", "unittest", "discover", "-v"]],
    };
  }
  if (lang === "go" || filePaths.has("go.mod")) {
    return {
      install: ["go", ["mod", "tidy"]],
      build: ["go", ["build", "./..."]],
      test: ["go", ["test", "-v", "./..."]],
    };
  }
  if (lang === "java" || filePaths.has("pom.xml")) {
    return {
      build: ["mvn", ["-B", "compile"]],
      test: ["mvn", ["-B", "test"]],
    };
  }
  if (lang === "csharp") {
    return {
      install: ["dotnet", ["restore"]],
      build: ["dotnet", ["build", "--no-restore"]],
      test: ["dotnet", ["test", "--no-build"]],
    };
  }
  if (lang === "cpp") {
    return {
      install: ["cmake", ["-B", "build"]],
      build: ["cmake", ["--build", "build"]],
      test: ["ctest", ["--test-dir", "build", "--output-on-failure"]],
    };
  }
  return null;
}

/**
 * Extracts safe dummy environment variables from `.env.example` merged with smoke-test defaults
 * so servers that validate env vars at startup can boot cleanly inside the isolated microVM.
 */
export function parseEnvExampleDefaults(
  files: Array<{ path: string; content: string }>
): Record<string, string> {
  const env: Record<string, string> = {
    CI: "true",
    NODE_ENV: "test",
    HOST: "127.0.0.1",
    PORT: String(SMOKE_PORT),
    JWT_SECRET: "smoke-test-jwt-secret-0123456789abcdef",
    DATABASE_URL: "postgresql://smoke:smoke@127.0.0.1:5432/smoke?sslmode=disable",
    REDIS_URL: "redis://127.0.0.1:6379/0",
    LOG_LEVEL: "info",
  };

  const envFile = files.find((f) => f.path === ".env.example");
  if (!envFile) return env;

  for (const rawLine of envFile.content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).replace(/^export\s+/, "").trim();
    const val = line.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    if (!/^[A-Z][A-Z0-9_]{1,64}$/.test(key)) continue;
    // Always pin PORT/HOST to our smoke probe address
    if (key === "PORT" || key === "HOST") continue;
    if (!env[key] && val) {
      env[key] = val;
    } else if (!env[key]) {
      env[key] = "smoke-test-value";
    }
  }

  return env;
}

/**
 * Detects a safe shell startup command for an HTTP server inside the Sandbox.
 * Returns null for libraries or CLIs without an HTTP server entrypoint.
 */
export function detectSmokeStartCommand(
  language: string,
  files: Array<{ path: string; content: string }>
): string | null {
  const lang = language.toLowerCase();
  const hasHttpSignals = files.some(
    (f) =>
      !f.path.startsWith("docs/") &&
      !f.path.startsWith("tests/") &&
      /\b(listen\(|createServer|FastAPI|uvicorn|http\.ListenAndServe|chi\.NewRouter|gin\.Default|express\(|fastify\(|Hono|SpringApplication|WebApplication\.CreateBuilder|\/healthz)\b/.test(
        f.content
      )
  );
  if (!hasHttpSignals) return null;

  if (lang === "typescript" || files.some((f) => f.path === "package.json")) {
    const pkgFile = files.find((f) => f.path === "package.json");
    let scripts: Record<string, string> = {};
    let deps: Record<string, string> = {};
    if (pkgFile) {
      try {
        const parsed = JSON.parse(pkgFile.content) as {
          scripts?: Record<string, string>;
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        };
        scripts = parsed.scripts || {};
        deps = { ...(parsed.dependencies || {}), ...(parsed.devDependencies || {}) };
      } catch {
        // ignore invalid package.json
      }
    }

    if (scripts.build && scripts.start) {
      return "npm run build >/tmp/valkyrie_smoke_build.log 2>&1 && npm run start";
    }
    const tsEntry = files.find((f) =>
      ["src/index.ts", "src/server.ts", "src/main.ts", "index.ts", "server.ts"].includes(f.path)
    );
    if (tsEntry && deps.tsx) {
      return `npx tsx ${tsEntry.path}`;
    }
    if (scripts.start) {
      return "npm run start";
    }
    if (tsEntry) {
      return `node --experimental-strip-types ${tsEntry.path}`;
    }
    return null;
  }

  if (lang === "python") {
    for (const f of files) {
      if (!f.path.endsWith(".py") || f.path.startsWith("tests/")) continue;
      const appMatch = f.content.match(/^(?:app|application)\s*=\s*(?:FastAPI|create_app|Starlette)\s*\(/m);
      if (appMatch) {
        const mod = f.path.replace(/\.py$/, "").replace(/\//g, ".");
        const attr = f.content.match(/^(app|application)\s*=/m)?.[1] || "app";
        return `python3 -m uvicorn ${mod}:${attr} --host 127.0.0.1 --port ${SMOKE_PORT}`;
      }
      const factoryMatch = f.content.match(/^def\s+(create_app)\s*\(/m);
      if (factoryMatch && /FastAPI|Starlette/.test(f.content)) {
        const mod = f.path.replace(/\.py$/, "").replace(/\//g, ".");
        return `python3 -m uvicorn ${mod}:create_app --factory --host 127.0.0.1 --port ${SMOKE_PORT}`;
      }
    }
    const pyMain = files.find((f) => ["main.py", "app.py", "src/main.py"].includes(f.path));
    if (pyMain) return `python3 ${pyMain.path}`;
    return null;
  }

  if (lang === "go") {
    const cmdMain = files.find((f) => /^cmd\/[^/]+\/main\.go$/.test(f.path));
    if (cmdMain) {
      const dir = cmdMain.path.slice(0, cmdMain.path.lastIndexOf("/"));
      return `go run ./${dir}`;
    }
    if (files.some((f) => f.path === "main.go")) {
      return "go run .";
    }
    return null;
  }

  if (lang === "csharp") {
    return `dotnet run --no-build --urls http://127.0.0.1:${SMOKE_PORT}`;
  }

  return null;
}

async function runLiveHttpSmokeTest(
  sandbox: Sandbox,
  language: string,
  files: Array<{ path: string; content: string }>
): Promise<{
  status: SmokeTestStatus;
  summary: string;
  endpoint?: string;
  statusCode?: number;
  errorDetail?: string;
}> {
  const startCmd = detectSmokeStartCommand(language, files);
  if (!startCmd) {
    return {
      status: "skipped",
      summary: "No HTTP server entrypoint detected (library/CLI project)",
    };
  }

  // Self-contained Node probe inside the microVM (always available in Vercel Sandbox base image)
  // Boots the server, polls /healthz -> /health -> /api/health -> / for up to 10s, and stops cleanly.
  const probeScript = `
const { spawn } = require("child_process");
const startMs = Date.now();
const server = spawn("sh", ["-c", ${JSON.stringify(startCmd)}], {
  env: process.env,
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
let exited = false;
let exitCode = null;
server.stdout.on("data", (d) => { logs = (logs + d.toString()).slice(-3000); });
server.stderr.on("data", (d) => { logs = (logs + d.toString()).slice(-3000); });
server.on("exit", (code) => { exited = true; exitCode = code; });

const paths = ["/healthz", "/health", "/api/health", "/"];

async function probe() {
  const deadline = Date.now() + 10000;
  let lastNon2xx = null;
  while (Date.now() < deadline) {
    if (exited) break;
    for (const p of paths) {
      try {
        const res = await fetch("http://127.0.0.1:${SMOKE_PORT}" + p, {
          signal: AbortSignal.timeout(1200),
        });
        if (res.status >= 200 && res.status < 400) {
          const elapsed = ((Date.now() - startMs) / 1000).toFixed(1);
          console.log(JSON.stringify({ ok: true, endpoint: p, statusCode: res.status, elapsed }));
          server.kill("SIGTERM");
          process.exit(0);
        }
        if (res.status !== 404) {
          lastNon2xx = { endpoint: p, statusCode: res.status };
        }
      } catch {}
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  server.kill("SIGTERM");
  if (lastNon2xx && lastNon2xx.statusCode < 500) {
    const elapsed = ((Date.now() - startMs) / 1000).toFixed(1);
    console.log(JSON.stringify({ ok: true, endpoint: lastNon2xx.endpoint, statusCode: lastNon2xx.statusCode, elapsed }));
    process.exit(0);
  }
  console.log(JSON.stringify({ ok: false, exited, exitCode, lastNon2xx, logs }));
  process.exit(1);
}
probe();
`;

  const smokeRes = await sandbox.runCommand("node", ["-e", probeScript]);
  const rawOut = stripAnsi(await smokeRes.stdout()).trim();
  const rawErr = stripAnsi(await smokeRes.stderr()).trim();

  try {
    const lastLine = rawOut.split("\n").filter(Boolean).pop() || "{}";
    const parsed = JSON.parse(lastLine) as {
      ok?: boolean;
      endpoint?: string;
      statusCode?: number;
      elapsed?: string;
      exited?: boolean;
      exitCode?: number | null;
      lastNon2xx?: { endpoint: string; statusCode: number } | null;
      logs?: string;
    };

    if (parsed.ok && parsed.endpoint && parsed.statusCode) {
      return {
        status: "pass",
        endpoint: parsed.endpoint,
        statusCode: parsed.statusCode,
        summary: `HTTP smoke passed (GET ${parsed.endpoint} -> ${parsed.statusCode} in ${parsed.elapsed || "?"}s)`,
      };
    }

    const detail = (parsed.logs || rawErr || `Server exited with code ${parsed.exitCode}`).trim();
    const reason = parsed.exited
      ? `Server crashed on startup (exit ${parsed.exitCode})`
      : parsed.lastNon2xx
        ? `GET ${parsed.lastNon2xx.endpoint} returned ${parsed.lastNon2xx.statusCode}`
        : `Server failed to respond on port ${SMOKE_PORT} within 10s`;

    return {
      status: "fail",
      statusCode: parsed.lastNon2xx?.statusCode,
      endpoint: parsed.lastNon2xx?.endpoint,
      summary: `HTTP smoke failed: ${reason}`,
      errorDetail: `[HTTP Smoke Test] ${reason}\nCommand: ${startCmd}\nStartup output:\n${detail.slice(0, 1500)}`,
    };
  } catch {
    const detail = (rawErr || rawOut || "HTTP smoke probe failed").slice(0, 1200);
    return {
      status: "fail",
      summary: `HTTP smoke failed (${detail.slice(0, 120)})`,
      errorDetail: `[HTTP Smoke Test]\n${detail}`,
    };
  }
}

/**
 * Runs isolated build + test + live HTTP startup smoke verification inside an ephemeral
 * Vercel Sandbox Firecracker microVM. Gracefully degrades when Sandbox is disabled.
 */
export async function runSandboxVerification(params: {
  language: string;
  files: Array<{ path: string; content: string }>;
  enabled: boolean;
}): Promise<SandboxVerificationResult> {
  if (!params.enabled) {
    return {
      executed: false,
      buildPassed: false,
      testsPassed: false,
      smokeStatus: "pending",
      smokeSummary: "Sandbox disabled — enable in /admin for live HTTP startup checks.",
      buildSummary: "Sandbox disabled — static OWASP audit complete; enable Sandbox in /admin for live checks.",
      testSummary: "Sandbox disabled — automated test suite generated and ready for CI.",
      logs: [],
      errors: [],
    };
  }

  const commands = getCommandsForLanguage(params.language, params.files);
  if (!commands) {
    return {
      executed: false,
      buildPassed: false,
      testsPassed: false,
      smokeStatus: "skipped",
      smokeSummary: `No smoke profile for '${params.language}'.`,
      buildSummary: `No sandbox command profile for '${params.language}'.`,
      testSummary: `No sandbox test profile for '${params.language}'.`,
      logs: [],
      errors: [],
    };
  }

  const logs: string[] = [];
  const errors: string[] = [];
  let sandbox: Sandbox | null = null;

  try {
    const sandboxEnv = parseEnvExampleDefaults(params.files);
    sandbox = await Sandbox.create({
      timeout: 180_000,
      resources: { vcpus: 2 },
      env: sandboxEnv,
    });

    const writableFiles = params.files
      .map((f) => ({ path: normalizeVirtualPath(f.path), content: f.content }))
      .filter((f) => !f.path.startsWith("docs/") && isValidFilePath(f.path))
      .map((f) => ({
        path: f.path,
        content: Buffer.from(f.content, "utf-8"),
      }));

    if (writableFiles.length > 0) {
      await sandbox.writeFiles(writableFiles);
    }

    if (commands.install) {
      const [bin, args] = commands.install;
      const installRes = await sandbox.runCommand(bin, args);
      const out = stripAnsi(await installRes.stdout());
      if (out) logs.push(`[install] ${out.slice(0, 2000)}`);
      if (installRes.exitCode !== 0) {
        const err = stripAnsi(await installRes.stderr());
        logs.push(`[install warning] ${err.slice(0, 1000)}`);
      }
    }

    // 1. Build / Type-check
    const [buildBin, buildArgs] = commands.build;
    const buildRes = await sandbox.runCommand(buildBin, buildArgs);
    const buildOut = stripAnsi(await buildRes.stdout());
    const buildErr = stripAnsi(await buildRes.stderr());
    if (buildOut) logs.push(`[build] ${buildOut.slice(0, 3000)}`);

    if (buildRes.exitCode !== 0) {
      const msg = (buildErr || buildOut || `Build exited with code ${buildRes.exitCode}`).slice(0, 3000);
      errors.push(msg);
      return {
        executed: true,
        buildPassed: false,
        testsPassed: false,
        smokeStatus: "skipped",
        smokeSummary: "Skipped due to build failure",
        buildSummary: `Build failed (${buildBin} ${buildArgs.join(" ")})`,
        testSummary: "Skipped due to build failure",
        logs,
        errors,
      };
    }

    // 2. Unit & Security Tests
    const [testBin, testArgs] = commands.test;
    const testRes = await sandbox.runCommand(testBin, testArgs);
    const testOut = stripAnsi(await testRes.stdout());
    const testErr = stripAnsi(await testRes.stderr());
    if (testOut) logs.push(`[test] ${testOut.slice(0, 3000)}`);

    const testsPassed = testRes.exitCode === 0;
    if (!testsPassed) {
      const msg = (testErr || testOut || `Tests exited with code ${testRes.exitCode}`).slice(0, 3000);
      errors.push(msg);
    }

    // 3. Live HTTP Startup Smoke Test (runs in the same microVM right after build succeeds)
    const smoke = await runLiveHttpSmokeTest(sandbox, params.language, params.files);
    logs.push(`[smoke] ${smoke.summary}`);
    if (smoke.status === "fail" && smoke.errorDetail) {
      errors.push(smoke.errorDetail);
    }

    return {
      executed: true,
      buildPassed: true,
      testsPassed,
      smokeStatus: smoke.status,
      smokeSummary: smoke.summary,
      smokeEndpoint: smoke.endpoint,
      smokeStatusCode: smoke.statusCode,
      buildSummary: `Build passed (${buildBin} ${buildArgs.join(" ")})`,
      testSummary: testsPassed
        ? `All tests passed (${testBin} ${testArgs.join(" ")})`
        : `Tests failed (${testBin} ${testArgs.join(" ")})`,
      logs,
      errors,
    };
  } catch (err) {
    const msg = stripAnsi(err instanceof Error ? err.message : String(err));
    return {
      executed: false,
      buildPassed: false,
      testsPassed: false,
      smokeStatus: "pending",
      smokeSummary: "Sandbox unavailable — skipped live HTTP smoke test.",
      buildSummary: `Sandbox unavailable: ${msg.slice(0, 160)}`,
      testSummary: "Fallback to static OWASP audit & GitHub Actions CI",
      logs,
      errors: [msg],
    };
  } finally {
    if (sandbox) {
      await sandbox.stop().catch(() => {});
    }
  }
}
