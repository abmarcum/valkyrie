import path from "path";

export function isValidProjectId(id: unknown): id is string {
  return typeof id === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
}

export function resolveSafePath(baseDir: string, ...segments: string[]): string | null {
  for (const seg of segments) {
    if (typeof seg !== "string" || seg.includes("\0")) {
      return null;
    }
  }
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...segments);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    return null;
  }
  return resolvedTarget;
}

export function extractJsonBlock(str: string): string {
  if (!str) return "";
  let cleaned = str.replace(/```json/gi, "").replace(/```/g, "").trim();

  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    cleaned = cleaned.substring(firstBrace, lastBrace + 1);
  } else {
    const firstBracket = cleaned.indexOf("[");
    const lastBracket = cleaned.lastIndexOf("]");
    if (firstBracket !== -1 && lastBracket > firstBracket) {
      cleaned = cleaned.substring(firstBracket, lastBracket + 1);
    }
  }

  // Strip JS single-line comments (// comment) outside URLs and trailing commas before braces/brackets
  cleaned = cleaned
    .replace(/(^|[^:])\/\/.*/gm, "$1")
    .replace(/,\s*([}\]])/g, "$1")
    .trim();

  return cleaned;
}

const VALID_FILE_EXTENSIONS = new Set([
  ".go", ".ts", ".tsx", ".js", ".jsx", ".py", ".java", ".cpp", ".c", ".h",
  ".cs", ".rb", ".php", ".rs", ".sql", ".css", ".html", ".json", ".yaml",
  ".yml", ".md", ".txt", ".sh", ".dockerfile", ".mod", ".work", ".sum", ".env",
  ".tf", ".tfvars", ".hcl", ".proto", ".graphql", ".toml", ".ini", ".cfg",
  ".xml", ".csproj", ".gitignore"
]);

const KNOWN_FILENAMES = new Set([
  "dockerfile", "makefile", "license", "go.mod", "go.sum", "go.work",
  "package.json", "tsconfig.json", "requirements.txt", "readme.md",
  "pom.xml", "cmakelists.txt", ".gitignore", "pyproject.toml"
]);

export function isValidFilePath(filePath: string): boolean {
  if (!filePath || typeof filePath !== "string") return false;
  if (filePath.includes("\0")) return false;
  const clean = filePath.trim().replace(/^[`'"]+|[`'"]+$/g, "").replace(/[:]$/, "");
  if (!clean || clean.startsWith("#") || clean.startsWith("-") || clean.includes("..")) return false;
  if (clean.startsWith("/") || clean.startsWith("\\") || /^[a-zA-Z]:/.test(clean) || path.isAbsolute(clean)) return false;
  if (clean.includes(" ") || clean.includes("=") || clean.includes("*") || clean.includes("<") || clean.includes(">") || clean.includes("://")) return false;
  if (clean.toLowerCase().startsWith("http:") || clean.toLowerCase().startsWith("https:") || clean.toLowerCase().startsWith("github.com")) return false;

  const segments = clean.split(/[/\\]/);
  // Reject paths where any parent directory segment has a file extension or known filename (e.g. main.go/proxy.go)
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i];
    const segExt = path.extname(seg).toLowerCase();
    if (segExt && VALID_FILE_EXTENSIONS.has(segExt)) {
      return false;
    }
    if (KNOWN_FILENAMES.has(seg.toLowerCase())) {
      return false;
    }
  }

  const base = path.basename(clean);
  const baseLower = base.toLowerCase();

  if (KNOWN_FILENAMES.has(baseLower)) return true;

  const ext = path.extname(clean).toLowerCase();
  if (VALID_FILE_EXTENSIONS.has(ext)) {
    const originalExt = path.extname(clean);
    if (originalExt !== ext && !KNOWN_FILENAMES.has(baseLower)) {
      return false;
    }
    return true;
  }
  return false;
}
