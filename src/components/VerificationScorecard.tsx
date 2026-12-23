"use client";

import React, { useState } from "react";

export type ScorecardPhaseId =
  | "PLANNING"
  | "GENERATING"
  | "REVIEWING"
  | "AUDITING"
  | "VERIFYING"
  | "DOCUMENTING";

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
  smoke?: {
    status: "pass" | "fail" | "pending" | "skipped";
    summary: string;
    endpoint?: string;
    statusCode?: number;
  };
  quality?: QualityGatesData;
  updatedAt: string;
}

const PHASE_CONTROLS: Array<{ id: ScorecardPhaseId; label: string }> = [
  { id: "PLANNING", label: "Plan" },
  { id: "GENERATING", label: "Generate" },
  { id: "REVIEWING", label: "Review" },
  { id: "AUDITING", label: "Audit" },
  { id: "VERIFYING", label: "Verify" },
  { id: "DOCUMENTING", label: "Docs & IaC" },
];

function statusBadge(status: "pass" | "warn" | "fail" | "pending" | "skipped") {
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
  onRunPhase,
  verifying,
  runningPhase,
  isBusy,
}: {
  scorecard: VerificationScorecardData;
  prUrl?: string | null;
  onOpenFile?: (filePath: string) => void;
  onRunVerify?: () => void;
  onRunPhase?: (phase: ScorecardPhaseId, mode: "single" | "continue", forceRestart?: boolean) => void;
  verifying?: boolean;
  runningPhase?: ScorecardPhaseId | null;
  isBusy?: boolean;
}) {
  const [showFindings, setShowFindings] = useState(false);
  const [showQuality, setShowQuality] = useState(false);
  const [selectedPhase, setSelectedPhase] = useState<ScorecardPhaseId>("REVIEWING");

  const controlsDisabled = Boolean(isBusy || verifying || runningPhase);

  return (
    <div className="bg-white border border-black/[0.06] rounded-3xl p-5 sm:p-6 shadow-[0_2px_16px_rgba(0,0,0,0.04)] space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold tracking-[-0.02em] text-[#1D1D1F]">
            Scorecard
          </h2>
          <p className="text-xs text-[#6E6E73] mt-0.5">
            Security, quality gates, build, and tests.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {onRunVerify && (
            <button
              type="button"
              disabled={controlsDisabled}
              onClick={onRunVerify}
              className="px-3 py-1 rounded-full text-xs font-medium bg-[#F5F5F7] hover:bg-[#E8E8ED] text-[#1D1D1F] transition-colors disabled:opacity-50 cursor-pointer"
            >
              {verifying ? "Checking…" : "Quick Verify"}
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
        {/* Security OWASP */}
        <div className="rounded-2xl bg-[#FAFAFC] border border-black/[0.06] p-3.5 flex flex-col justify-between gap-2">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-[#86868B] uppercase tracking-wider">
                Security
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
                {showFindings ? "Hide findings" : `${scorecard.security.findings.length} finding(s)`}
              </button>
            )}
          </div>
          {onRunPhase && (
            <div className="flex items-center gap-1.5 pt-2 border-t border-black/[0.05]">
              <button
                type="button"
                disabled={controlsDisabled}
                onClick={() => onRunPhase("AUDITING", "single")}
                className="px-2.5 py-1 rounded-full text-[10px] font-medium bg-white hover:bg-[#F0F0F4] border border-black/[0.08] text-[#1D1D1F] disabled:opacity-40 cursor-pointer"
              >
                {runningPhase === "AUDITING" ? "Running…" : "Restart Audit"}
              </button>
              <button
                type="button"
                disabled={controlsDisabled}
                onClick={() => onRunPhase("AUDITING", "continue")}
                className="px-2.5 py-1 rounded-full text-[10px] font-medium text-[#0071E3] hover:bg-blue-50 disabled:opacity-40 cursor-pointer"
              >
                Continue →
              </button>
            </div>
          )}
        </div>

        {/* Quality Gates */}
        {scorecard.quality && (
          <div className="rounded-2xl bg-[#FAFAFC] border border-black/[0.06] p-3.5 flex flex-col justify-between gap-2">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-[#86868B] uppercase tracking-wider">
                  Quality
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
                {scorecard.quality.stubCount} stubs •{" "}
                {scorecard.quality.importIssueCount + scorecard.quality.manifestIssueCount} imports/deps
              </p>
              <p className="text-[11px] text-[#6E6E73]">
                PRD coverage: <strong>{scorecard.quality.traceability.coveragePct}%</strong>
                {scorecard.quality.traceability.totalRequirements > 0
                  ? ` (${scorecard.quality.traceability.totalRequirements})`
                  : ""}
              </p>
              {scorecard.quality.findings.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowQuality((prev) => !prev)}
                  className="text-[11px] font-medium text-[#0071E3] hover:underline cursor-pointer"
                >
                  {showQuality ? "Hide issues" : `${scorecard.quality.findings.length} issue(s)`}
                </button>
              )}
            </div>
            {onRunPhase && (
              <div className="flex items-center gap-1.5 pt-2 border-t border-black/[0.05]">
                <button
                  type="button"
                  disabled={controlsDisabled}
                  onClick={() => onRunPhase("REVIEWING", "single")}
                  className="px-2.5 py-1 rounded-full text-[10px] font-medium bg-white hover:bg-[#F0F0F4] border border-black/[0.08] text-[#1D1D1F] disabled:opacity-40 cursor-pointer"
                >
                  {runningPhase === "REVIEWING" ? "Running…" : "Restart Review"}
                </button>
                <button
                  type="button"
                  disabled={controlsDisabled}
                  onClick={() => onRunPhase("REVIEWING", "continue")}
                  className="px-2.5 py-1 rounded-full text-[10px] font-medium text-[#0071E3] hover:bg-blue-50 disabled:opacity-40 cursor-pointer"
                >
                  Continue →
                </button>
              </div>
            )}
          </div>
        )}

        {/* Build */}
        <div className="rounded-2xl bg-[#FAFAFC] border border-black/[0.06] p-3.5 flex flex-col justify-between gap-2">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-[#86868B] uppercase tracking-wider">
                Build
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
            {scorecard.smoke && (
              <div className="pt-1.5 mt-1.5 border-t border-black/[0.04] space-y-1">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[10px] font-medium uppercase tracking-wider text-[#86868B]">
                    HTTP Smoke
                  </span>
                  <span
                    className={`px-1.5 py-0.5 rounded-full text-[9px] font-semibold uppercase border ${statusBadge(
                      scorecard.smoke.status
                    )}`}
                  >
                    {scorecard.smoke.status}
                  </span>
                </div>
                <p className="text-[11px] text-[#6E6E73] leading-snug">{scorecard.smoke.summary}</p>
              </div>
            )}
          </div>
          {onRunPhase && (
            <div className="flex items-center gap-1.5 pt-2 border-t border-black/[0.05]">
              <button
                type="button"
                disabled={controlsDisabled}
                onClick={() => onRunPhase("GENERATING", "continue", false)}
                className="px-2.5 py-1 rounded-full text-[10px] font-medium bg-white hover:bg-[#F0F0F4] border border-black/[0.08] text-[#1D1D1F] disabled:opacity-40 cursor-pointer"
              >
                {runningPhase === "GENERATING" ? "Running…" : "Continue Build"}
              </button>
              <button
                type="button"
                disabled={controlsDisabled}
                onClick={() => onRunPhase("VERIFYING", "single")}
                className="px-2.5 py-1 rounded-full text-[10px] font-medium text-[#0071E3] hover:bg-blue-50 disabled:opacity-40 cursor-pointer"
              >
                Verify
              </button>
            </div>
          )}
        </div>

        {/* Tests */}
        <div className="rounded-2xl bg-[#FAFAFC] border border-black/[0.06] p-3.5 flex flex-col justify-between gap-2">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-[#86868B] uppercase tracking-wider">
                Tests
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
                Open PR →
              </a>
            )}
          </div>
          {onRunPhase && (
            <div className="flex items-center gap-1.5 pt-2 border-t border-black/[0.05]">
              <button
                type="button"
                disabled={controlsDisabled}
                onClick={() => onRunPhase("VERIFYING", "single")}
                className="px-2.5 py-1 rounded-full text-[10px] font-medium bg-white hover:bg-[#F0F0F4] border border-black/[0.08] text-[#1D1D1F] disabled:opacity-40 cursor-pointer"
              >
                {runningPhase === "VERIFYING" ? "Running…" : "Restart QA"}
              </button>
              <button
                type="button"
                disabled={controlsDisabled}
                onClick={() => onRunPhase("VERIFYING", "continue")}
                className="px-2.5 py-1 rounded-full text-[10px] font-medium text-[#0071E3] hover:bg-blue-50 disabled:opacity-40 cursor-pointer"
              >
                Continue →
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Phase Restart / Continue Bar */}
      {onRunPhase && (
        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-black/[0.06]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-medium text-[#6E6E73]">Phase</span>
            <select
              value={selectedPhase}
              onChange={(e) => setSelectedPhase(e.target.value as ScorecardPhaseId)}
              disabled={controlsDisabled}
              className="bg-[#FAFAFC] border border-[#D2D2D7] rounded-full px-3 py-1 text-xs font-medium text-[#1D1D1F]"
            >
              {PHASE_CONTROLS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={controlsDisabled}
              onClick={() => onRunPhase(selectedPhase, "single", selectedPhase === "GENERATING")}
              className="px-3.5 py-1.5 rounded-full text-xs font-medium bg-[#F5F5F7] hover:bg-[#E8E8ED] text-[#1D1D1F] disabled:opacity-40 cursor-pointer"
            >
              {runningPhase === selectedPhase ? "Starting…" : "Restart Phase"}
            </button>
            <button
              type="button"
              disabled={controlsDisabled}
              onClick={() => onRunPhase(selectedPhase, "continue", false)}
              className="px-3.5 py-1.5 rounded-full text-xs font-medium bg-[#0071E3] hover:bg-[#0077ED] text-white disabled:opacity-40 cursor-pointer"
            >
              Continue from Phase →
            </button>
          </div>
        </div>
      )}

      {showFindings && scorecard.security.findings.length > 0 && (
        <div className="space-y-1.5 pt-2 border-t border-black/[0.06]">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#6E6E73]">
            Security Findings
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
            Quality Findings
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
