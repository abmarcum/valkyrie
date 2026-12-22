import path from "path";

export function isValidProjectId(id: unknown): id is string {
  return typeof id === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
}

export function normalizeVirtualPath(rawPath: string): string {
  return rawPath
    .trim()
    .replace(/^[`'"]+|[`'"]+$/g, "")
    .replace(/\\/g, "/")
    .replace(/^\.\/+/, "")
    .replace(/^\/+/, "")
    .replace(/\/+/g, "/")
    .replace(/:$/, "");
}

export function isGitInternalPath(relPath: string): boolean {
  const normalized = normalizeVirtualPath(relPath);
  return (
    normalized === ".git" ||
    normalized.startsWith(".git/") ||
    normalized.includes("/.git/") ||
    normalized === ".valkyrie" ||
    normalized.startsWith(".valkyrie/")
  );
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

  cleaned = cleaned
    .replace(/(^|[^:])\/\/.*/gm, "$1")
    .replace(/,\s*([}\]])/g, "$1")
    .trim();

  return cleaned;
}

const VALID_FILE_EXTENSIONS = new Set([
  ".go", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".java", ".cpp", ".c", ".h", ".hpp",
  ".cs", ".rb", ".php", ".rs", ".sql", ".css", ".scss", ".html", ".json", ".yaml", ".yml",
  ".md", ".txt", ".sh", ".dockerfile", ".mod", ".work", ".sum", ".env", ".example",
  ".tf", ".tfvars", ".hcl", ".proto", ".graphql", ".toml", ".ini", ".cfg",
  ".xml", ".csproj", ".sln", ".gitignore", ".prisma", ".mmd",
]);

const KNOWN_FILENAMES = new Set([
  "dockerfile", "makefile", "license", "go.mod", "go.sum", "go.work",
  "package.json", "tsconfig.json", "requirements.txt", "readme.md",
  "pom.xml", "cmakelists.txt", ".gitignore", "pyproject.toml", ".env.example",
  "docker-compose.yml", "docker-compose.yaml",
]);

export function isValidFilePath(filePath: string): boolean {
  if (!filePath || typeof filePath !== "string") return false;
  if (filePath.includes("\0")) return false;
  const clean = normalizeVirtualPath(filePath);
  if (!clean || clean.startsWith("#") || clean.startsWith("-") || clean.includes("..")) return false;
  if (clean.startsWith("/") || clean.startsWith("\\") || /^[a-zA-Z]:/.test(clean)) return false;
  if (
    clean.includes(" ") ||
    clean.includes("=") ||
    clean.includes("*") ||
    clean.includes("<") ||
    clean.includes(">") ||
    clean.includes("://")
  ) {
    return false;
  }
  if (isGitInternalPath(clean)) return false;

  const segments = clean.split("/");
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i];
    if (!seg || seg === "." || seg === "..") return false;
    const segExt = path.posix.extname(seg).toLowerCase();
    if (segExt && VALID_FILE_EXTENSIONS.has(segExt)) {
      return false;
    }
    if (KNOWN_FILENAMES.has(seg.toLowerCase())) {
      return false;
    }
  }

  const base = path.posix.basename(clean);
  const baseLower = base.toLowerCase();
  if (KNOWN_FILENAMES.has(baseLower)) return true;

  const ext = path.posix.extname(clean).toLowerCase();
  if (VALID_FILE_EXTENSIONS.has(ext)) return true;
  return false;
}
