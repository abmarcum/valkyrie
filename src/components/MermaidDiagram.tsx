"use client";

import React, { useEffect, useId, useState } from "react";

export function extractMermaidBlocks(markdown: string): string[] {
  if (!markdown) return [];
  const blocks: string[] = [];
  const regex = /```mermaid\s*\r?\n([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(markdown)) !== null) {
    const code = (match[1] || "").trim();
    if (code) blocks.push(code);
  }
  return blocks;
}

export function sanitizeSvg(rawSvg: string): string {
  return rawSvg
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(?:xlink:)?href\s*=\s*["']\s*javascript:[^"']*["']/gi, "");
}

function SingleMermaidCanvas({ code, idx }: { code: string; idx: number }) {
  const reactId = useId().replace(/[^a-zA-Z0-9]/g, "");
  const [svg, setSvg] = useState<string>("");
  const [error, setError] = useState<string>("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const mermaid = (await import("mermaid")).default;
        mermaid.initialize({
          startOnLoad: false,
          theme: "neutral",
          securityLevel: "strict",
          fontFamily: "-apple-system, BlinkMacSystemFont, sans-serif",
        });
        const rendered = await mermaid.render(`mmd_${reactId}_${idx}`, code);
        if (!cancelled) {
          setSvg(sanitizeSvg(rendered.svg));
          setError("");
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Diagram syntax could not be rendered.");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [code, idx, reactId]);

  if (error) {
    return (
      <div className="rounded-2xl border border-amber-200 bg-amber-50/50 p-4 space-y-2">
        <div className="text-[11px] font-medium text-amber-800">
          Mermaid Preview Fallback ({error.slice(0, 120)})
        </div>
        <pre className="text-xs font-mono text-[#1D1D1F] overflow-x-auto whitespace-pre-wrap">{code}</pre>
      </div>
    );
  }

  if (!svg) {
    return (
      <div className="rounded-2xl border border-black/[0.06] bg-[#FAFAFC] p-8 text-center text-xs text-[#86868B]">
        Rendering architecture diagram…
      </div>
    );
  }

  return (
    <div
      className="rounded-2xl border border-black/[0.06] bg-white p-4 overflow-x-auto flex justify-center"
      // Safe: rendered with mermaid securityLevel: 'strict' (HTML tags & scripts stripped)
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}

export function MermaidDiagramGallery({ markdown }: { markdown: string }) {
  const blocks = extractMermaidBlocks(markdown);

  if (blocks.length === 0) {
    return (
      <div className="py-10 text-center rounded-2xl border border-dashed border-[#D2D2D7] bg-[#FAFAFC]">
        <p className="text-sm font-medium text-[#1D1D1F]">No Mermaid Diagrams Found</p>
        <p className="text-xs text-[#86868B] mt-1">
          Architecture diagrams from <code className="font-mono">docs/architecture.md</code> appear here automatically.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {blocks.map((code, i) => (
        <div key={i} className="space-y-1.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#86868B]">
            Architecture Diagram {i + 1}
          </div>
          <SingleMermaidCanvas code={code} idx={i} />
        </div>
      ))}
    </div>
  );
}
