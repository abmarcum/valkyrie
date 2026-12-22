"use client";

import React, { useState } from "react";

export interface SecurityFinding {
  file: string;
  line: number;
  severity: "high" | "medium";
  rule: string;
  message: string;
}

export interface QualityFinding {
  category: "stub" | "import" | "manifest" | "env";
  severity: "high" | "medium";
  file: string;
  line?: number;
  message: string;
}

export interface QualityGatesData {
  status: "pass" | "warn" | "fail";
  stubCount: number;
  importIssueCount: number;
  manifestIssueCount: number;
  undocumentedEnvVars: string[];
  findings: QualityFinding[];
  traceability: {
    totalRequirements: number;
    coveredInContract: number;
    coveredInCode: number;
    coveredInTests: number;
    coveragePct: number;
    missingIds: string[];
  };
}

export interface VerificationScorecardData {
  overallStatus: "pass" | "warn" | "fail" | "pending";
  security: {
    status: "pass" | "warn" | "fail";
    highCount: number;
    mediumCount: number;
    findings: SecurityFinding[];
  };
  build: {
    status: "pass" | "fail" | "pending";
    summary: string;
  };
  tests: {
    status: "pass" | "fail" | "pending";
    summary: string;
  };
  quality?: QualityGatesData;
  updatedAt: string;
}

function statusBadge(status: "pass" | "warn" | "fail" | "pending") {
  if (status === "pass") return "bg-emerald-50 text-emerald-700 border-emerald-200/80";
  if (status === "warn") return "bg-amber-50 text-amber-800 border-amber-200/80";
  if (status === "fail") return "bg-red-50 text-red-600 border-red-200/80";
  return "bg-[#F5F5F7] text-[#6E6E73] border-black/[0.08]";
}

function isSafeHttpUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function VerificationScorecard({
  scorecard,
  prUrl,
  onOpenFile,
  onRunVerify,
  verifying,
}: {
  scorecard: VerificationScorecardData;
  prUrl?: string | null;
  onOpenFile?: (filePath: string) => void;
  onRunVerify?: () => void;
  verifying?: boolean;
}) {
  const [showFindings, setShowFindings] = useState(false);
  const [showQuality, setShowQuality] = useState(false);

  return (
    <div className="bg-white border border-black/[0.06] rounded-3xl p-5 sm:p-6 shadow-[0_2px_16px_rgba(0,0,0,0.04)] space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold tracking-[-0.02em] text-[#1D1D1F]">
            Verification &amp; Quality Scorecard
          </h2>
          <p className="text-xs text-[#6E6E73] mt-0.5">
            Deterministic OWASP scan, static quality gates (stubs/imports/manifests/env/PRD traceability), and optional Sandbox QA
          </p>
        </div>
        <div className="flex items-center gap-2">
          {onRunVerify && (
            <button
              type="button"
              disabled={verifying}
              onClick={onRunVerify}
              className="px-3 py-1 rounded-full text-xs font-medium bg-[#F5F5F7] hover:bg-[#E8E8ED] text-[#1D1D1F] transition-colors disabled:opacity-50 cursor-pointer"
            >
              {verifying ? "Verifying…" : "Re-run Verify"}
            </button>
          )}
          <span
            className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold uppercase border ${statusBadge(
              scorecard.overallStatus
            )}`}
          >
            {scorecard.overallStatus}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-2xl bg-[#FAFAFC] border border-black/[0.06] p-3.5 space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-[#86868B] uppercase tracking-wider">
              Security OWASP
            </span>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase border ${statusBadge(
                scorecard.security.status
              )}`}
            >
              {scorecard.security.status}
            </span>
          </div>
          <p className="text-xs font-medium text-[#1D1D1F]">
            {scorecard.security.highCount} high • {scorecard.security.mediumCount} medium
          </p>
          {scorecard.security.findings.length > 0 && (
            <button
              type="button"
              onClick={() => setShowFindings((prev) => !prev)}
              className="text-[11px] font-medium text-[#0071E3] hover:underline cursor-pointer"
            >
              {showFindings ? "Hide findings" : `Inspect ${scorecard.security.findings.length} finding(s)`}
            </button>
          )}
        </div>

        {scorecard.quality && (
          <div className="rounded-2xl bg-[#FAFAFC] border border-black/[0.06] p-3.5 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-[#86868B] uppercase tracking-wider">
                Quality Gates
              </span>
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase border ${statusBadge(
                  scorecard.quality.status
                )}`}
              >
                {scorecard.quality.status}
              </span>
            </div>
            <p className="text-xs font-medium text-[#1D1D1F]">
              {scorecard.quality.stubCount} stubs • {scorecard.quality.importIssueCount + scorecard.quality.manifestIssueCount} import/dep
            </p>
            <p className="text-[11px] text-[#6E6E73]">
              PRD Traceability: <strong>{scorecard.quality.traceability.coveragePct}%</strong>
              {scorecard.quality.traceability.totalRequirements > 0
                ? ` (${scorecard.quality.traceability.totalRequirements} reqs)`
                : ""}
            </p>
            {scorecard.quality.findings.length > 0 && (
              <button
                type="button"
                onClick={() => setShowQuality((prev) => !prev)}
                className="text-[11px] font-medium text-[#0071E3] hover:underline cursor-pointer"
              >
                {showQuality ? "Hide issues" : `Inspect ${scorecard.quality.findings.length} issue(s)`}
              </button>
            )}
          </div>
        )}

        <div className="rounded-2xl bg-[#FAFAFC] border border-black/[0.06] p-3.5 space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-[#86868B] uppercase tracking-wider">
              Build Check
            </span>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase border ${statusBadge(
                scorecard.build.status
              )}`}
            >
              {scorecard.build.status}
            </span>
          </div>
          <p className="text-xs text-[#6E6E73] leading-snug">{scorecard.build.summary}</p>
        </div>

        <div className="rounded-2xl bg-[#FAFAFC] border border-black/[0.06] p-3.5 space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-[#86868B] uppercase tracking-wider">
              QA Test Suite
            </span>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase border ${statusBadge(
                scorecard.tests.status
              )}`}
            >
              {scorecard.tests.status}
            </span>
          </div>
          <p className="text-xs text-[#6E6E73] leading-snug">{scorecard.tests.summary}</p>
          {isSafeHttpUrl(prUrl) && (
            <a
              href={prUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-block text-[11px] font-medium text-[#0071E3] hover:underline"
            >
              View Pull Request →
            </a>
          )}
        </div>
      </div>

      {showFindings && scorecard.security.findings.length > 0 && (
        <div className="space-y-1.5 pt-2 border-t border-black/[0.06]">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#6E6E73]">
            OWASP Security Findings
          </div>
          {scorecard.security.findings.map((finding, idx) => (
            <div
              key={`${finding.file}-${finding.line}-${idx}`}
              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#FAFAFC] border border-black/[0.06] text-xs"
            >
              <div className="min-w-0">
                <span
                  className={`inline-block mr-2 px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase ${
                    finding.severity === "high"
                      ? "bg-red-50 text-red-600"
                      : "bg-amber-50 text-amber-800"
                  }`}
                >
                  {finding.severity}
                </span>
                <span className="font-mono font-medium text-[#1D1D1F]">
                  {finding.file}:{finding.line}
                </span>
                <span className="text-[#6E6E73] ml-2">{finding.message}</span>
              </div>
              {onOpenFile && (
                <button
                  type="button"
                  onClick={() => onOpenFile(finding.file)}
                  className="text-[11px] font-medium text-[#0071E3] hover:underline shrink-0 cursor-pointer"
                >
                  Open
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {showQuality && scorecard.quality && scorecard.quality.findings.length > 0 && (
        <div className="space-y-1.5 pt-2 border-t border-black/[0.06]">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#6E6E73]">
            Static Quality Gate Findings
          </div>
          {scorecard.quality.findings.map((finding, idx) => (
            <div
              key={`${finding.file}-${finding.category}-${idx}`}
              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#FAFAFC] border border-black/[0.06] text-xs"
            >
              <div className="min-w-0">
                <span
                  className={`inline-block mr-2 px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase ${
                    finding.severity === "high"
                      ? "bg-red-50 text-red-600"
                      : "bg-amber-50 text-amber-800"
                  }`}
                >
                  {finding.category}
                </span>
                <span className="font-mono font-medium text-[#1D1D1F]">
                  {finding.file}
                  {finding.line ? `:${finding.line}` : ""}
                </span>
                <span className="text-[#6E6E73] ml-2">{finding.message}</span>
              </div>
              {onOpenFile && finding.file !== ".env.example" && (
                <button
                  type="button"
                  onClick={() => onOpenFile(finding.file)}
                  className="text-[11px] font-medium text-[#0071E3] hover:underline shrink-0 cursor-pointer"
                >
                  Open
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
