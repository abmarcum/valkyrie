"use client";

import React, { useMemo, useState } from "react";

type LangFamily =
  | "ts"
  | "python"
  | "go"
  | "clike"
  | "sql"
  | "yaml"
  | "json"
  | "hcl"
  | "docker"
  | "shell"
  | "markup"
  | "css"
  | "plain";

interface LangInfo {
  family: LangFamily;
  label: string;
}

export function detectLanguage(filePath: string): LangInfo {
  const lower = (filePath || "").toLowerCase();
  const base = lower.split("/").pop() || lower;

  if (base === "dockerfile" || base.startsWith("dockerfile.")) {
    return { family: "docker", label: "Dockerfile" };
  }
  if (base === "makefile") return { family: "shell", label: "Makefile" };
  if (base.startsWith(".env")) return { family: "shell", label: "Env" };

  const ext = base.includes(".") ? base.slice(base.lastIndexOf(".")) : "";
  switch (ext) {
    case ".ts":
    case ".tsx":
      return { family: "ts", label: "TypeScript" };
    case ".js":
    case ".jsx":
    case ".mjs":
    case ".cjs":
      return { family: "ts", label: "JavaScript" };
    case ".py":
      return { family: "python", label: "Python" };
    case ".go":
      return { family: "go", label: "Go" };
    case ".java":
      return { family: "clike", label: "Java" };
    case ".cs":
      return { family: "clike", label: "C#" };
    case ".cpp":
    case ".cc":
    case ".cxx":
    case ".c":
    case ".h":
    case ".hpp":
      return { family: "clike", label: "C/C++" };
    case ".sql":
      return { family: "sql", label: "SQL" };
    case ".yaml":
    case ".yml":
      return { family: "yaml", label: "YAML" };
    case ".json":
      return { family: "json", label: "JSON" };
    case ".tf":
    case ".tfvars":
    case ".hcl":
      return { family: "hcl", label: "Terraform" };
    case ".sh":
    case ".bash":
    case ".zsh":
      return { family: "shell", label: "Shell" };
    case ".html":
    case ".htm":
    case ".xml":
    case ".svg":
      return { family: "markup", label: ext.slice(1).toUpperCase() };
    case ".css":
      return { family: "css", label: "CSS" };
    case ".md":
    case ".mdx":
    case ".markdown":
      return { family: "plain", label: "Markdown" };
    case ".toml":
      return { family: "yaml", label: "TOML" };
    case ".prisma":
      return { family: "hcl", label: "Prisma" };
    default:
      return { family: "plain", label: "Text" };
  }
}

type TokenType =
  | "plain"
  | "comment"
  | "string"
  | "keyword"
  | "type"
  | "number"
  | "key"
  | "func"
  | "decorator";

interface Token {
  type: TokenType;
  value: string;
}

const TOKEN_CLASSES: Record<TokenType, string> = {
  plain: "text-[#1D1D1F]",
  comment: "text-[#8E8E93] italic",
  string: "text-[#C41A16]",
  keyword: "text-[#9B2393] font-medium",
  type: "text-[#1C69A8]",
  number: "text-[#1C00CF]",
  key: "text-[#0F68A0] font-medium",
  func: "text-[#326D74]",
  decorator: "text-[#804FB8] font-medium",
};

const KEYWORDS: Record<LangFamily, Set<string>> = {
  ts: new Set([
    "import", "export", "from", "default", "as", "type", "interface", "enum", "class",
    "extends", "implements", "const", "let", "var", "function", "async", "await",
    "return", "if", "else", "for", "of", "in", "while", "do", "switch", "case", "break",
    "continue", "try", "catch", "finally", "throw", "new", "typeof", "keyof", "readonly",
    "private", "public", "protected", "static", "abstract", "void", "null", "undefined",
    "true", "false", "this", "super", "satisfies", "declare",
  ]),
  python: new Set([
    "import", "from", "as", "def", "async", "await", "class", "return", "yield", "if",
    "elif", "else", "for", "in", "while", "break", "continue", "pass", "try", "except",
    "finally", "raise", "with", "lambda", "and", "or", "not", "is", "None", "True",
    "False", "global", "nonlocal", "assert", "del", "match", "case",
  ]),
  go: new Set([
    "package", "import", "func", "type", "struct", "interface", "map", "chan", "var",
    "const", "return", "if", "else", "for", "range", "switch", "case", "default",
    "break", "continue", "go", "defer", "select", "fallthrough", "goto", "true", "false",
    "nil", "iota",
  ]),
  clike: new Set([
    "package", "import", "using", "namespace", "include", "class", "struct", "interface",
    "record", "enum", "public", "private", "protected", "internal", "static", "final",
    "readonly", "const", "constexpr", "virtual", "override", "abstract", "async", "await",
    "void", "var", "auto", "return", "if", "else", "for", "foreach", "while", "do",
    "switch", "case", "default", "break", "continue", "try", "catch", "finally", "throw",
    "new", "this", "super", "base", "extends", "implements", "throws", "null", "nullptr",
    "true", "false", "template", "typename",
  ]),
  sql: new Set([
    "SELECT", "FROM", "WHERE", "INSERT", "INTO", "VALUES", "UPDATE", "SET", "DELETE",
    "CREATE", "ALTER", "DROP", "TABLE", "INDEX", "UNIQUE", "PRIMARY", "KEY", "FOREIGN",
    "REFERENCES", "NOT", "NULL", "DEFAULT", "CONSTRAINT", "ON", "CASCADE", "JOIN",
    "LEFT", "RIGHT", "INNER", "OUTER", "GROUP", "BY", "ORDER", "ASC", "DESC", "LIMIT",
    "OFFSET", "AND", "OR", "IN", "EXISTS", "BEGIN", "COMMIT", "ROLLBACK", "TRANSACTION",
    "IF", "AS", "CHECK", "WITH", "RETURNING", "CONCURRENTLY",
  ]),
  yaml: new Set(["true", "false", "null", "yes", "no"]),
  json: new Set(["true", "false", "null"]),
  hcl: new Set([
    "resource", "data", "variable", "output", "locals", "module", "provider", "terraform",
    "required_providers", "backend", "model", "enum", "datasource", "generator", "true", "false", "null",
  ]),
  docker: new Set([
    "FROM", "AS", "WORKDIR", "COPY", "ADD", "RUN", "CMD", "ENTRYPOINT", "ENV", "ARG",
    "EXPOSE", "USER", "VOLUME", "HEALTHCHECK", "LABEL", "SHELL",
  ]),
  shell: new Set([
    "if", "then", "else", "elif", "fi", "for", "in", "do", "done", "while", "case",
    "esac", "function", "export", "local", "return", "exit", "set", "echo", "cd", "true", "false",
  ]),
  markup: new Set([]),
  css: new Set(["@media", "@import", "@keyframes", "@layer", "important"]),
  plain: new Set([]),
};

const BUILTIN_TYPES = new Set([
  "string", "number", "boolean", "unknown", "never", "any", "bigint", "symbol",
  "int", "int8", "int16", "int32", "int64", "uint", "uint32", "uint64", "float32", "float64",
  "byte", "rune", "bool", "error", "str", "float", "bytes", "list", "dict", "set", "tuple",
  "UUID", "Date", "Promise", "Record", "Array", "Map", "Set", "Partial", "Required",
  "String", "Integer", "Long", "Double", "Boolean", "List", "Optional", "Task",
  "VARCHAR", "TEXT", "UUID", "TIMESTAMPTZ", "TIMESTAMP", "BIGINT", "INTEGER", "BOOLEAN", "JSONB", "NUMERIC",
]);

function usesHashComment(family: LangFamily): boolean {
  return family === "python" || family === "yaml" || family === "shell" || family === "docker" || family === "hcl";
}

function usesSlashComment(family: LangFamily): boolean {
  return family === "ts" || family === "go" || family === "clike" || family === "hcl" || family === "css";
}

function tokenizeLine(
  line: string,
  family: LangFamily,
  inBlockComment: boolean
): { tokens: Token[]; inBlockComment: boolean } {
  if (family === "plain") {
    return { tokens: [{ type: "plain", value: line }], inBlockComment: false };
  }

  const tokens: Token[] = [];
  const kwSet = KEYWORDS[family];
  let i = 0;
  let blockComment = inBlockComment;

  const push = (type: TokenType, value: string) => {
    if (!value) return;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.type === type) {
      prev.value += value;
    } else {
      tokens.push({ type, value });
    }
  };

  // YAML / Env / TOML key prefix at start of line
  if (family === "yaml" || family === "shell") {
    const keyMatch = line.match(/^(\s*-?\s*)([A-Za-z_][\w.-]*)(\s*[:=])/);
    if (keyMatch && !line.trimStart().startsWith("#")) {
      push("plain", keyMatch[1]);
      push("key", keyMatch[2]);
      push("plain", keyMatch[3]);
      i = keyMatch[0].length;
    }
  }

  while (i < line.length) {
    // Continue multiline /* ... */ comment
    if (blockComment) {
      const end = line.indexOf("*/", i);
      if (end === -1) {
        push("comment", line.slice(i));
        i = line.length;
      } else {
        push("comment", line.slice(i, end + 2));
        i = end + 2;
        blockComment = false;
      }
      continue;
    }

    const ch = line[i];
    const next = line[i + 1] || "";

    // Comments
    if (usesSlashComment(family) && ch === "/" && next === "/") {
      push("comment", line.slice(i));
      break;
    }
    if (usesSlashComment(family) && ch === "/" && next === "*") {
      const end = line.indexOf("*/", i + 2);
      if (end === -1) {
        push("comment", line.slice(i));
        blockComment = true;
        break;
      }
      push("comment", line.slice(i, end + 2));
      i = end + 2;
      continue;
    }
    if (usesHashComment(family) && ch === "#") {
      push("comment", line.slice(i));
      break;
    }
    if (family === "sql" && ch === "-" && next === "-") {
      push("comment", line.slice(i));
      break;
    }
    if (family === "markup" && line.startsWith("<!--", i)) {
      const end = line.indexOf("-->", i + 4);
      if (end === -1) {
        push("comment", line.slice(i));
        break;
      }
      push("comment", line.slice(i, end + 3));
      i = end + 3;
      continue;
    }

    // Strings ("...", '...', `...`)
    if (ch === '"' || ch === "'" || (ch === "`" && (family === "ts" || family === "go" || family === "shell"))) {
      const quote = ch;
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === "\\" && quote !== "`") {
          j += 2;
          continue;
        }
        if (line[j] === quote) {
          j++;
          break;
        }
        j++;
      }
      const strVal = line.slice(i, j);
      // JSON property keys: "key":
      if (family === "json" && quote === '"' && /^\s*:/.test(line.slice(j))) {
        push("key", strVal);
      } else {
        push("string", strVal);
      }
      i = j;
      continue;
    }

    // Decorators / Annotations (@decorator)
    if (ch === "@" && (family === "python" || family === "ts" || family === "clike" || family === "hcl")) {
      const m = line.slice(i).match(/^@[A-Za-z_][\w.]*/);
      if (m) {
        push("decorator", m[0]);
        i += m[0].length;
        continue;
      }
    }

    // Markup tags (<tagName, </tagName)
    if (family === "markup" && ch === "<") {
      const m = line.slice(i).match(/^<\/?[A-Za-z][\w:-]*/);
      if (m) {
        push("keyword", m[0]);
        i += m[0].length;
        continue;
      }
    }

    // Numbers
    if (/\d/.test(ch) && (i === 0 || !/[A-Za-z_$]/.test(line[i - 1]))) {
      const m = line.slice(i).match(/^(0x[0-9a-fA-F_]+|\d[\d_]*(\.\d[\d_]*)?([eE][+-]?\d+)?)/);
      if (m) {
        push("number", m[0]);
        i += m[0].length;
        continue;
      }
    }

    // Identifiers / Keywords / Types / Function calls
    if (/[A-Za-z_$]/.test(ch)) {
      const m = line.slice(i).match(/^[A-Za-z_$][\w$]*/);
      if (m) {
        const word = m[0];
        const afterIdx = i + word.length;
        const nextChar = line[afterIdx] || "";
        const lookup = family === "sql" || family === "docker" ? word.toUpperCase() : word;

        if (kwSet.has(lookup)) {
          push("keyword", word);
        } else if (BUILTIN_TYPES.has(word) || BUILTIN_TYPES.has(lookup)) {
          push("type", word);
        } else if (nextChar === "(") {
          push("func", word);
        } else if (/^[A-Z][a-zA-Z0-9]*$/.test(word) && word.length > 1 && family !== "sql" && family !== "docker") {
          push("type", word);
        } else {
          push("plain", word);
        }
        i = afterIdx;
        continue;
      }
    }

    push("plain", ch);
    i++;
  }

  return { tokens, inBlockComment: blockComment };
}

export function CodeViewer({
  filePath,
  content,
}: {
  filePath: string;
  content: string;
}) {
  const [copied, setCopied] = useState(false);
  const lang = useMemo(() => detectLanguage(filePath), [filePath]);

  const tokenizedLines = useMemo(() => {
    const rawLines = (content || "").replace(/\r\n/g, "\n").split("\n");
    const result: Token[][] = [];
    let inBlockComment = false;
    for (const line of rawLines) {
      const res = tokenizeLine(line, lang.family, inBlockComment);
      result.push(res.tokens);
      inBlockComment = res.inBlockComment;
    }
    return result;
  }, [content, lang.family]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // clipboard unavailable
    }
  };

  if (!content) {
    return (
      <div className="p-6 text-center text-xs text-[#86868B] rounded-2xl bg-[#FAFAFC] border border-black/[0.05]">
        Select a file to view its contents.
      </div>
    );
  }

  return (
    <div className="rounded-2xl overflow-hidden border border-black/[0.06] bg-[#FAFAFC]">
      <div className="flex items-center justify-between px-3.5 py-1.5 bg-[#F5F5F7] border-b border-black/[0.05] text-[11px] text-[#6E6E73]">
        <div className="flex items-center gap-2">
          <span className="font-medium text-[#1D1D1F]">{lang.label}</span>
          <span>•</span>
          <span>{tokenizedLines.length} lines</span>
        </div>
        <button
          type="button"
          onClick={handleCopy}
          className="px-2.5 py-0.5 rounded-full bg-white hover:bg-[#EBEBF0] border border-black/[0.08] text-[10px] font-medium text-[#1D1D1F] transition-colors cursor-pointer"
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>

      <div className="overflow-auto max-h-[520px] custom-scrollbar">
        <table className="w-full border-collapse font-mono text-xs leading-relaxed">
          <tbody>
            {tokenizedLines.map((tokens, idx) => (
              <tr key={idx} className="hover:bg-black/[0.02]">
                <td className="select-none text-right align-top pl-3 pr-3 py-0 text-[11px] text-[#A1A1A6] border-r border-black/[0.05] w-10">
                  {idx + 1}
                </td>
                <td className="pl-3.5 pr-4 py-0 whitespace-pre-wrap break-words">
                  {tokens.length === 0 ? (
                    "\u00A0"
                  ) : (
                    tokens.map((tok, ti) => (
                      <span key={ti} className={TOKEN_CLASSES[tok.type]}>
                        {tok.value}
                      </span>
                    ))
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
