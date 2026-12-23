"use client";

import React from "react";

const MARKDOWN_EXTS = new Set([".md", ".mdx", ".markdown"]);
const SANDBOX_HTML_EXTS = new Set([".html", ".htm", ".svg"]);

function getExt(filePath: string): string {
  const lower = (filePath || "").toLowerCase();
  const idx = lower.lastIndexOf(".");
  return idx >= 0 ? lower.slice(idx) : "";
}

export function isPreviewableMarkup(filePath: string): boolean {
  const ext = getExt(filePath);
  return MARKDOWN_EXTS.has(ext) || SANDBOX_HTML_EXTS.has(ext);
}

function isSafeLinkHref(href: string): boolean {
  const trimmed = href.trim();
  if (trimmed.startsWith("#") || trimmed.startsWith("/")) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:" || parsed.protocol === "mailto:";
  } catch {
    return false;
  }
}

/**
 * Renders inline Markdown tokens (`code`, **bold**, *italic*, ~~strike~~, [label](url))
 * purely as React elements with zero raw HTML injection.
 */
function renderInline(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const pattern =
    /(`[^`]+`|\*\*[^*]+\*\*|__[^_]+__|~~[^~]+~~|\*[^*\n]+\*|_[^_\n]+_|\[([^\]]+)\]\(([^)\s]+)\))/g;

  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIdx) {
      nodes.push(text.slice(lastIdx, match.index));
    }

    const token = match[0];
    if (token.startsWith("`")) {
      nodes.push(
        <code
          key={key++}
          className="px-1.5 py-0.5 rounded-md bg-black/[0.05] font-mono text-[11px] text-[#1D1D1F]"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith("**") || token.startsWith("__")) {
      nodes.push(
        <strong key={key++} className="font-semibold text-[#1D1D1F]">
          {renderInline(token.slice(2, -2))}
        </strong>
      );
    } else if (token.startsWith("~~")) {
      nodes.push(
        <del key={key++} className="text-[#86868B]">
          {renderInline(token.slice(2, -2))}
        </del>
      );
    } else if (token.startsWith("*") || token.startsWith("_")) {
      nodes.push(
        <em key={key++} className="italic">
          {renderInline(token.slice(1, -1))}
        </em>
      );
    } else if (token.startsWith("[")) {
      const label = match[2] || "";
      const href = match[3] || "";
      if (isSafeLinkHref(href)) {
        const external = href.startsWith("http");
        nodes.push(
          <a
            key={key++}
            href={href}
            target={external ? "_blank" : undefined}
            rel={external ? "noopener noreferrer" : undefined}
            className="text-[#0071E3] hover:underline"
          >
            {label}
          </a>
        );
      } else {
        nodes.push(label);
      }
    }

    lastIdx = match.index + token.length;
  }

  if (lastIdx < text.length) {
    nodes.push(text.slice(lastIdx));
  }
  return nodes;
}

function isTableSeparator(line: string): boolean {
  return /^\s*\|?(\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/.test(line);
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

function renderMarkdownBlocks(markdown: string): React.ReactNode[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks: React.ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Blank line
    if (!line.trim()) {
      i++;
      continue;
    }

    // Fenced code block
    const fenceMatch = line.match(/^```([\w.+-]*)/);
    if (fenceMatch) {
      const lang = fenceMatch[1] || "";
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length && lines[i].startsWith("```")) i++;
      blocks.push(
        <div
          key={key++}
          className="rounded-2xl overflow-hidden border border-black/[0.06] bg-white my-3"
        >
          {lang && (
            <div className="px-3.5 py-1.5 bg-[#F5F5F7] border-b border-black/[0.05] text-[10px] font-mono uppercase tracking-wider text-[#6E6E73]">
              {lang}
            </div>
          )}
          <pre className="p-3.5 text-[11px] font-mono leading-relaxed overflow-x-auto text-[#1D1D1F]">
            {codeLines.join("\n")}
          </pre>
        </div>
      );
      continue;
    }

    // Heading (# .. ######)
    const headingMatch = line.match(/^(#{1,6})\s+(.*)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const content = renderInline(headingMatch[2].trim());
      const cls =
        level === 1
          ? "text-xl font-semibold tracking-[-0.02em] text-[#1D1D1F] pb-2 border-b border-black/[0.06] mt-4 first:mt-0"
          : level === 2
            ? "text-base font-semibold tracking-[-0.015em] text-[#1D1D1F] mt-5 first:mt-0"
            : level === 3
              ? "text-sm font-semibold text-[#1D1D1F] mt-4 first:mt-0"
              : "text-xs font-semibold uppercase tracking-wide text-[#6E6E73] mt-3";
      blocks.push(
        <div key={key++} className={cls}>
          {content}
        </div>
      );
      i++;
      continue;
    }

    // Horizontal rule
    if (/^\s*(---+|\*\*\*+|___+)\s*$/.test(line)) {
      blocks.push(<hr key={key++} className="my-4 border-black/[0.08]" />);
      i++;
      continue;
    }

    // Table
    if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      blocks.push(
        <div
          key={key++}
          className="overflow-x-auto rounded-2xl border border-black/[0.06] bg-white my-3"
        >
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="bg-[#F5F5F7] border-b border-black/[0.06]">
                {headers.map((h, hi) => (
                  <th key={hi} className="px-3 py-2 font-semibold text-[#1D1D1F]">
                    {renderInline(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, ri) => (
                <tr key={ri} className="border-b border-black/[0.04] last:border-b-0">
                  {headers.map((_, ci) => (
                    <td key={ci} className="px-3 py-2 text-[#424245] align-top">
                      {renderInline(row[ci] || "")}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // Blockquote
    if (line.trimStart().startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trimStart().startsWith(">")) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i++;
      }
      blocks.push(
        <blockquote
          key={key++}
          className="border-l-2 border-[#0071E3]/50 pl-3.5 py-1 my-2 text-xs text-[#6E6E73] italic space-y-1"
        >
          {quoteLines.map((ql, qi) => (
            <p key={qi}>{renderInline(ql)}</p>
          ))}
        </blockquote>
      );
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: React.ReactNode[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const rawItem = lines[i].replace(/^\s*[-*+]\s+/, "");
        const taskMatch = rawItem.match(/^\[( |x|X)\]\s+(.*)$/);
        if (taskMatch) {
          const checked = taskMatch[1].toLowerCase() === "x";
          items.push(
            <li key={i} className="flex items-start gap-2 list-none -ml-4">
              <span
                className={`mt-0.5 inline-flex items-center justify-center w-3.5 h-3.5 rounded text-[9px] border shrink-0 ${
                  checked
                    ? "bg-emerald-50 border-emerald-300 text-emerald-700"
                    : "bg-white border-[#D2D2D7] text-transparent"
                }`}
              >
                ✓
              </span>
              <span>{renderInline(taskMatch[2])}</span>
            </li>
          );
        } else {
          items.push(<li key={i}>{renderInline(rawItem)}</li>);
        }
        i++;
      }
      blocks.push(
        <ul key={key++} className="list-disc pl-5 my-2 space-y-1 text-xs text-[#424245] leading-relaxed">
          {items}
        </ul>
      );
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: React.ReactNode[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(<li key={i}>{renderInline(lines[i].replace(/^\s*\d+\.\s+/, ""))}</li>);
        i++;
      }
      blocks.push(
        <ol key={key++} className="list-decimal pl-5 my-2 space-y-1 text-xs text-[#424245] leading-relaxed">
          {items}
        </ol>
      );
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,6}\s|```|\s*[-*+]\s|\s*\d+\.\s|\s*>|\s*(---+|\*\*\*+|___+)\s*$)/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i++;
    }
    blocks.push(
      <p key={key++} className="text-xs text-[#424245] leading-relaxed my-2">
        {renderInline(paraLines.join(" "))}
      </p>
    );
  }

  return blocks;
}

export function MarkupPreview({
  filePath,
  content,
}: {
  filePath: string;
  content: string;
}) {
  const ext = getExt(filePath);

  if (!content.trim()) {
    return (
      <div className="p-6 text-center text-xs text-[#86868B] rounded-2xl bg-[#FAFAFC] border border-black/[0.05]">
        No content to preview.
      </div>
    );
  }

  if (SANDBOX_HTML_EXTS.has(ext)) {
    const srcDoc =
      ext === ".svg"
        ? `<!doctype html><html><body style="margin:0;padding:16px;display:flex;align-items:center;justify-content:center;background:#fafafa;">${content}</body></html>`
        : content;
    return (
      <div className="rounded-2xl overflow-hidden border border-black/[0.06] bg-white">
        <iframe
          title={`Preview ${filePath}`}
          sandbox=""
          srcDoc={srcDoc}
          className="w-full h-[520px] bg-white"
        />
      </div>
    );
  }

  return (
    <div className="overflow-auto max-h-[520px] p-5 rounded-2xl bg-[#FAFAFC] border border-black/[0.05] custom-scrollbar space-y-1">
      {renderMarkdownBlocks(content)}
    </div>
  );
}
