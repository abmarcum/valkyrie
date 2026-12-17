import fs from "fs";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { extractPublicSignatures } from "../codegen/contracts";
import { resolveSafePathNoSymlink } from "../codegen/pathSafety";

const execFileAsync = promisify(execFile);

export interface RepoImportResult {
  success: boolean;
  detectedLanguage: string;
  fileCount: number;
  contextDigest: string;
  message: string;
}

const ALLOWED_HTTPS_GIT_REGEX = /^https:\/\/[a-zA-Z0-9.-]+(?:\/[a-zA-Z0-9_.-]+){2,}(?:\.git)?$/;

export function isValidImportRepoUrl(url: string): boolean {
  if (!url || typeof url !== "string") return false;
  const trimmed = url.trim();
  if (!ALLOWED_HTTPS_GIT_REGEX.test(trimmed)) return false;
  if (trimmed.includes("@") || trimmed.includes("..")) return false;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    // Block loopback and cloud metadata endpoints (SSRF protection)
    if (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host.startsWith("169.254.") ||
      host.startsWith("10.") ||
      host.startsWith("192.168.") ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function detectWorkspaceLanguage(dirPath: string): string {
  if (fs.existsSync(path.join(dirPath, "go.mod"))) return "go";
  if (fs.existsSync(path.join(dirPath, "pom.xml")) || fs.existsSync(path.join(dirPath, "build.gradle"))) return "java";
  if (fs.existsSync(path.join(dirPath, "CMakeLists.txt"))) return "cpp";
  if (fs.existsSync(path.join(dirPath, "requirements.txt")) || fs.existsSync(path.join(dirPath, "pyproject.toml"))) return "python";
  try {
    const rootFiles = fs.readdirSync(dirPath);
    if (rootFiles.some((f) => f.endsWith(".csproj") || f.endsWith(".sln"))) return "csharp";
  } catch { }
  return "typescript";
}

export function indexWorkspaceSignatures(dirPath: string, maxFiles: number = 60): { fileCount: number; digest: string } {
  const sections: string[] = [];
  let fileCount = 0;
  const skippedDirs = new Set(["node_modules", ".git", ".next", "dist", "build", "target", ".valkyrie", "vendor", "__pycache__"]);

  const walk = (dir: string, relBase: string = "") => {
    if (fileCount >= maxFiles) return;
    let entries: string[] = [];
    try {
      entries = fs.readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const entry of entries) {
      if (fileCount >= maxFiles) break;
      if (skippedDirs.has(entry)) continue;
      const fullPath = path.join(dir, entry);
      const relPath = relBase ? `${relBase}/${entry}` : entry;
      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(fullPath);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        walk(fullPath, relPath);
      } else if (stat.isFile() && stat.size <= 256 * 1024) {
        fileCount++;
        const safe = resolveSafePathNoSymlink(dirPath, relPath);
        if (!safe) continue;
        try {
          const content = fs.readFileSync(safe, "utf-8");
          const sigs = extractPublicSignatures(relPath, content);
          sections.push(`### ${relPath}\n${sigs || "(configuration / static asset)"}`);
        } catch { }
      }
    }
  };

  walk(dirPath);
  const digest = `# Imported Repository Architectural Index\n\nIndexed ${fileCount} files.\n\n${sections.join("\n\n")}`;
  return { fileCount, digest: digest.slice(0, 24_000) };
}

/**
 * Safely clones an existing HTTPS Git repository into the project workspace (depth 1)
 * and generates a compact public-signature digest for brownfield agent tasks.
 */
export async function importExistingRepository(params: {
  repoUrl: string;
  targetDir: string;
  token?: string;
}): Promise<RepoImportResult> {
  const { repoUrl, targetDir, token } = params;
  if (!isValidImportRepoUrl(repoUrl)) {
    return {
      success: false,
      detectedLanguage: "typescript",
      fileCount: 0,
      contextDigest: "",
      message: "Invalid or disallowed repository URL. Only public/enterprise HTTPS Git URLs are allowed."
    };
  }

  fs.mkdirSync(path.dirname(targetDir), { recursive: true });
  if (fs.existsSync(targetDir)) {
    fs.rmSync(targetDir, { recursive: true, force: true });
  }

  const cloneArgs: string[] = [];
  if (token) {
    const basicAuth = Buffer.from(`x-access-token:${token}`).toString("base64");
    cloneArgs.push("-c", `http.extraHeader=Authorization: Basic ${basicAuth}`);
  }
  cloneArgs.push("clone", "--depth", "1", "--single-branch", repoUrl.trim(), targetDir);

  try {
    await execFileAsync("git", cloneArgs, { timeout: 90_000 });
    const detectedLanguage = detectWorkspaceLanguage(targetDir);
    const { fileCount, digest } = indexWorkspaceSignatures(targetDir);

    const docsDir = path.join(targetDir, "docs");
    fs.mkdirSync(docsDir, { recursive: true });
    fs.writeFileSync(path.join(docsDir, "imported_context.md"), digest, "utf-8");

    return {
      success: true,
      detectedLanguage,
      fileCount,
      contextDigest: digest,
      message: `Cloned repository (${fileCount} files indexed, detected language: ${detectedLanguage}).`
    };
  } catch (err: any) {
    const sanitized = String(err?.message || "Clone failed")
      .replace(/Authorization:\s*Basic\s+[A-Za-z0-9+/=]+/gi, "Authorization: Basic ***");
    return {
      success: false,
      detectedLanguage: "typescript",
      fileCount: 0,
      contextDigest: "",
      message: `Failed to import repository: ${sanitized}`
    };
  }
}
