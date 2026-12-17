"use client";

import React, { useState } from "react";

export interface FileDiffRecord {
  id: string;
  timestamp: string;
  filePath: string;
  agent: string;
  reason: string;
  additions: number;
  deletions: number;
  unifiedDiff: string;
}

export function DiffViewer({
  diffs,
  emptyMessage = "No edits or diffs have been recorded for this file yet."
}: {
  diffs: FileDiffRecord[];
  emptyMessage?: string;
}) {
  const [selectedIdx, setSelectedIdx] = useState(0);

  if (!diffs || diffs.length === 0) {
    return (
      <div className="py-12 text-center rounded-2xl border border-dashed border-[#D2D2D7] bg-[#FAFAFC]">
        <p className="text-sm font-medium text-[#1D1D1F]">No Diff History</p>
        <p className="text-xs text-[#86868B] mt-1">{emptyMessage}</p>
      </div>
    );
  }

  const safeIdx = Math.min(selectedIdx, diffs.length - 1);
  const active = diffs[safeIdx];
  const lines = active.unifiedDiff.split(/\r?\n/);

  return (
    <div className="space-y-4">
      {diffs.length > 1 && (
        <div className="flex flex-wrap gap-1.5">
          {diffs.map((d, idx) => (
            <button
              key={d.id}
              type="button"
              onClick={() => setSelectedIdx(idx)}
              className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-colors cursor-pointer ${
                idx === safeIdx
                  ? "bg-[#1D1D1F] text-white border-[#1D1D1F]"
                  : "bg-[#F5F5F7] text-[#6E6E73] border-black/[0.06] hover:bg-[#E8E8ED] hover:text-[#1D1D1F]"
              }`}
            >
              <span>{d.agent}</span>
              <span className="ml-1.5 opacity-75 font-mono">
                +{d.additions}/-{d.deletions}
              </span>
            </button>
          ))}
        </div>
      )}

      <div className="rounded-2xl border border-black/[0.08] overflow-hidden bg-white">
        <div className="px-4 py-2.5 bg-[#FAFAFC] border-b border-black/[0.06] flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-[#1D1D1F]">{active.agent}</span>
            <span className="text-[#86868B]">•</span>
            <span className="text-[#6E6E73]">{active.reason}</span>
          </div>
          <div className="flex items-center gap-2 font-mono text-[11px]">
            <span className="text-emerald-700 font-semibold">+{active.additions}</span>
            <span className="text-red-600 font-semibold">-{active.deletions}</span>
            <span className="text-[#86868B] font-sans">
              {new Date(active.timestamp).toLocaleString()}
            </span>
          </div>
        </div>
        <div className="overflow-x-auto font-mono text-xs leading-relaxed">
          {lines.map((line, i) => {
            let rowClass = "text-[#1D1D1F] bg-white";
            if (line.startsWith("+") && !line.startsWith("+++")) {
              rowClass = "bg-emerald-50 text-emerald-900";
            } else if (line.startsWith("-") && !line.startsWith("---")) {
              rowClass = "bg-red-50 text-red-900";
            } else if (line.startsWith("@@")) {
              rowClass = "bg-blue-50/80 text-[#0071E3] font-semibold";
            } else if (line.startsWith("---") || line.startsWith("+++")) {
              rowClass = "bg-[#F5F5F7] text-[#6E6E73] font-medium";
            }
            return (
              <div key={i} className={`px-4 py-0.5 whitespace-pre ${rowClass}`}>
                {line || " "}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
