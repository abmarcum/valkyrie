import { Sandbox } from "@vercel/sandbox";
import { isValidFilePath, normalizeVirtualPath } from "../codegen/path-safety";

export interface SandboxVerificationResult {
  executed: boolean;
  buildPassed: boolean;
  testsPassed: boolean;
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

function getCommandsForLanguage(
  language: string,
  filePaths: Set<string>
): LanguageCommands | null {
  const lang = language.toLowerCase();
  if (lang === "typescript" || filePaths.has("package.json")) {
    return {
      install: ["npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts"]],
      build: filePaths.has("tsconfig.json") ? ["npx", ["tsc", "--noEmit"]] : ["node", ["-v"]],
      test: ["npm", ["test"]],
    };
  }
  if (lang === "python" || filePaths.has("requirements.txt")) {
    return {
      install: filePaths.has("requirements.txt")
        ? ["pip", ["install", "-r", "requirements.txt"]]
        : undefined,
      build: ["python3", ["-m", "compileall", "-q", "."]],
      test: ["python3", ["-m", "unittest", "discover", "-v"]],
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
 * Runs isolated build + test verification inside an ephemeral Vercel Sandbox Firecracker microVM.
 * Gracefully degrades when Vercel Sandbox is disabled or credentials are absent.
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
      buildSummary: "Vercel Sandbox disabled — static OWASP audit complete; run GitHub Actions CI or enable Sandbox in /admin.",
      testSummary: "Vercel Sandbox disabled — automated test suite generated and ready for CI.",
      logs: [],
      errors: [],
    };
  }

  const filePaths = new Set(params.files.map((f) => f.path));
  const commands = getCommandsForLanguage(params.language, filePaths);
  if (!commands) {
    return {
      executed: false,
      buildPassed: false,
      testsPassed: false,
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
    sandbox = await Sandbox.create({
      timeout: 180_000,
      resources: { vcpus: 2 },
      env: {
        CI: "true",
        NODE_ENV: "test",
      },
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
      const out = await installRes.stdout();
      if (out) logs.push(`[install] ${out.slice(0, 2000)}`);
      if (installRes.exitCode !== 0) {
        const err = await installRes.stderr();
        logs.push(`[install warning] ${err.slice(0, 1000)}`);
      }
    }

    const [buildBin, buildArgs] = commands.build;
    const buildRes = await sandbox.runCommand(buildBin, buildArgs);
    const buildOut = await buildRes.stdout();
    const buildErr = await buildRes.stderr();
    if (buildOut) logs.push(`[build] ${buildOut.slice(0, 3000)}`);

    if (buildRes.exitCode !== 0) {
      const msg = (buildErr || buildOut || `Build exited with code ${buildRes.exitCode}`).slice(0, 3000);
      errors.push(msg);
      return {
        executed: true,
        buildPassed: false,
        testsPassed: false,
        buildSummary: `Build failed (${buildBin} ${buildArgs.join(" ")})`,
        testSummary: "Skipped due to build failure",
        logs,
        errors,
      };
    }

    const [testBin, testArgs] = commands.test;
    const testRes = await sandbox.runCommand(testBin, testArgs);
    const testOut = await testRes.stdout();
    const testErr = await testRes.stderr();
    if (testOut) logs.push(`[test] ${testOut.slice(0, 3000)}`);

    if (testRes.exitCode !== 0) {
      const msg = (testErr || testOut || `Tests exited with code ${testRes.exitCode}`).slice(0, 3000);
      errors.push(msg);
      return {
        executed: true,
        buildPassed: true,
        testsPassed: false,
        buildSummary: `Build passed (${buildBin} ${buildArgs.join(" ")})`,
        testSummary: `Tests failed (${testBin} ${testArgs.join(" ")})`,
        logs,
        errors,
      };
    }

    return {
      executed: true,
      buildPassed: true,
      testsPassed: true,
      buildSummary: `Build passed (${buildBin} ${buildArgs.join(" ")})`,
      testSummary: `All tests passed (${testBin} ${testArgs.join(" ")})`,
      logs,
      errors: [],
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      executed: false,
      buildPassed: false,
      testsPassed: false,
      buildSummary: `Vercel Sandbox unavailable: ${msg.slice(0, 160)}`,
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
