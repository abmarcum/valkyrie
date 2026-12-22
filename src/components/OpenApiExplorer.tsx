"use client";

import React, { useMemo, useState } from "react";

export interface ParsedEndpoint {
  method: string;
  path: string;
  summary: string;
  operationId?: string;
}

const HTTP_METHODS = new Set(["get", "post", "put", "patch", "delete", "head", "options"]);

/**
 * Lightweight line-based OpenAPI 3.x YAML endpoint parser (zero external YAML parser dependency).
 */
export function parseOpenApiEndpoints(yamlText: string): {
  title: string;
  version: string;
  endpoints: ParsedEndpoint[];
} {
  if (!yamlText) return { title: "", version: "", endpoints: [] };
  const lines = yamlText.split(/\r?\n/);
  let title = "";
  let version = "";
  let inPaths = false;
  let currentPath = "";
  let currentMethod = "";
  const endpoints: ParsedEndpoint[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const indent = rawLine.length - rawLine.trimStart().length;

    if (!title && /^\s*title:\s*(.+)$/.test(rawLine)) {
      title = rawLine.replace(/^\s*title:\s*/, "").replace(/^['"]|['"]$/g, "").trim();
    }
    if (!version && /^\s*version:\s*(.+)$/.test(rawLine)) {
      version = rawLine.replace(/^\s*version:\s*/, "").replace(/^['"]|['"]$/g, "").trim();
    }

    if (indent === 0) {
      inPaths = trimmed === "paths:";
      currentPath = "";
      currentMethod = "";
      continue;
    }

    if (!inPaths) continue;

    if (indent === 2 && trimmed.startsWith("/") && trimmed.endsWith(":")) {
      currentPath = trimmed.slice(0, -1).replace(/^['"]|['"]$/g, "");
      currentMethod = "";
      continue;
    }

    if (indent === 4 && currentPath && trimmed.endsWith(":")) {
      const m = trimmed.slice(0, -1).toLowerCase();
      if (HTTP_METHODS.has(m)) {
        currentMethod = m.toUpperCase();
        endpoints.push({ method: currentMethod, path: currentPath, summary: "" });
      }
      continue;
    }

    if (indent >= 6 && currentPath && currentMethod && endpoints.length > 0) {
      const last = endpoints[endpoints.length - 1];
      if (trimmed.startsWith("summary:")) {
        last.summary = trimmed.slice("summary:".length).trim().replace(/^['"]|['"]$/g, "");
      } else if (trimmed.startsWith("operationId:")) {
        last.operationId = trimmed.slice("operationId:".length).trim().replace(/^['"]|['"]$/g, "");
      }
    }
  }

  return { title, version, endpoints };
}

function methodBadge(method: string): string {
  switch (method) {
    case "GET":
      return "bg-blue-50 text-[#0071E3] border-blue-200/80";
    case "POST":
      return "bg-emerald-50 text-emerald-700 border-emerald-200/80";
    case "PUT":
    case "PATCH":
      return "bg-amber-50 text-amber-800 border-amber-200/80";
    case "DELETE":
      return "bg-red-50 text-red-600 border-red-200/80";
    default:
      return "bg-[#F5F5F7] text-[#6E6E73] border-black/[0.08]";
  }
}

export function OpenApiExplorer({ yamlContent }: { yamlContent: string }) {
  const [filter, setFilter] = useState("");
  const [showRaw, setShowRaw] = useState(false);

  const parsed = useMemo(() => parseOpenApiEndpoints(yamlContent), [yamlContent]);
  const filtered = parsed.endpoints.filter(
    (e) =>
      !filter.trim() ||
      e.path.toLowerCase().includes(filter.toLowerCase()) ||
      e.method.toLowerCase().includes(filter.toLowerCase()) ||
      e.summary.toLowerCase().includes(filter.toLowerCase())
  );

  if (!yamlContent) {
    return (
      <div className="py-10 text-center rounded-2xl border border-dashed border-[#D2D2D7] bg-[#FAFAFC]">
        <p className="text-sm font-medium text-[#1D1D1F]">No OpenAPI 3.1 Spec Available</p>
        <p className="text-xs text-[#86868B] mt-1">
          The API Contract Designer generates <code className="font-mono">docs/openapi.yaml</code> during Planning.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-sm font-semibold text-[#1D1D1F]">
            {parsed.title || "OpenAPI 3.1 Specification"}
            {parsed.version && (
              <span className="ml-2 px-2 py-0.5 rounded-full text-[10px] font-mono bg-[#F5F5F7] text-[#6E6E73]">
                v{parsed.version}
              </span>
            )}
          </div>
          <div className="text-xs text-[#6E6E73]">{parsed.endpoints.length} endpoint(s) discovered</div>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="search"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter endpoints…"
            className="w-44 bg-[#F5F5F7] border border-black/[0.06] rounded-full px-3.5 py-1.5 text-xs focus:outline-none focus:bg-white focus:border-[#0071E3]"
          />
          <button
            type="button"
            onClick={() => setShowRaw((p) => !p)}
            className="px-3 py-1.5 rounded-full text-xs font-medium bg-[#F5F5F7] hover:bg-[#E8E8ED] text-[#1D1D1F] cursor-pointer"
          >
            {showRaw ? "Endpoint Cards" : "Raw YAML"}
          </button>
        </div>
      </div>

      {showRaw ? (
        <pre className="text-xs font-mono leading-relaxed overflow-auto max-h-[460px] p-4 rounded-2xl bg-[#FAFAFC] border border-black/[0.06] custom-scrollbar">
          {yamlContent}
        </pre>
      ) : (
        <div className="space-y-2 max-h-[460px] overflow-y-auto custom-scrollbar pr-1">
          {filtered.map((ep, idx) => (
            <div
              key={`${ep.method}-${ep.path}-${idx}`}
              className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 rounded-2xl bg-[#FAFAFC] border border-black/[0.06]"
            >
              <div className="flex items-center gap-3 min-w-0">
                <span
                  className={`px-2.5 py-0.5 rounded-lg text-[10px] font-mono font-bold border shrink-0 ${methodBadge(
                    ep.method
                  )}`}
                >
                  {ep.method}
                </span>
                <span className="font-mono text-xs font-semibold text-[#1D1D1F] truncate">
                  {ep.path}
                </span>
              </div>
              <span className="text-xs text-[#6E6E73] truncate max-w-md">
                {ep.summary || ep.operationId || "—"}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
