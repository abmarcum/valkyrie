"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { AppHeader, type HeaderUser } from "@/components/AppHeader";
import { ToastStack, useToast } from "@/components/AppleFeedback";
import {
  VerificationScorecard,
  type VerificationScorecardData,
} from "@/components/VerificationScorecard";
import { DiffViewer, type FileDiffRecord } from "@/components/DiffViewer";

interface RunLog {
  timestamp: string;
  agent: string;
  message: string;
  type: "info" | "success" | "warning" | "error";
}

interface WorkspaceFileItem {
  path: string;
  role: string;
  sizeBytes: number;
  updatedBy: string;
  updatedAt: string;
}

interface ContractSummary {
  moduleName: string;
  sharedContracts: string;
  waves: Array<Array<{ path: string; description: string; role: string; dependsOn: string[] }>>;
}

interface RunDetails {
  projectId: string;
  projectName: string;
  inputMode: string;
  description: string;
  language: string;
  cloud: string;
  dbPlatform: string;
  projectScope: string;
  vcsRepoUrl: string | null;
  prUrl: string | null;
  budgetUsd: number | null;
  status: string;
  costInfo: { promptTokens: number; completionTokens: number; costUSD: number };
  contract: ContractSummary | null;
  verificationReport: VerificationScorecardData | null;
  logs: RunLog[];
  files: WorkspaceFileItem[];
}

const ACTIVE_POLL_STATUSES = new Set([
  "PLANNING",
  "GENERATING",
  "REVIEWING",
  "AUDITING",
  "VERIFYING",
  "DOCUMENTING",
]);

function isSafeHttpsUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export default function ProjectRunPage() {
  const params = useParams<{ id: string }>();
  const projectId = params?.id;
  const router = useRouter();
  const { toasts, toast, dismiss } = useToast();

  const [user, setUser] = useState<HeaderUser | null>(null);
  const [run, setRun] = useState<RunDetails | null>(null);
  const [loading, setLoading] = useState(true);

  // File / Editor / Diff state
  const [selectedPath, setSelectedPath] = useState<string>("");
  const [fileContent, setFileContent] = useState<string>("");
  const [editorMode, setEditorMode] = useState<"view" | "edit" | "diffs">("view");
  const [draftContent, setDraftContent] = useState<string>("");
  const [fileDiffs, setFileDiffs] = useState<FileDiffRecord[]>([]);
  const [savingFile, setSavingFile] = useState(false);

  // Actions state
  const [approving, setApproving] = useState(false);
  const [revising, setRevising] = useState(false);
  const [specFeedback, setSpecFeedback] = useState("");
  const [iterating, setIterating] = useState(false);
  const [iterateInstruction, setIterateInstruction] = useState("");
  const [iteratePr, setIteratePr] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [repoUrlInput, setRepoUrlInput] = useState("");
  const repoUrlInitializedRef = useRef(false);
  const [pushingPr, setPushingPr] = useState(false);

  const fetchRun = useCallback(async () => {
    if (!projectId) return;
    const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}`);
    if (res.status === 401) {
      router.replace("/login");
      return;
    }
    if (res.ok) {
      const data = (await res.json()) as RunDetails;
      setRun(data);
      if (data.vcsRepoUrl && !repoUrlInitializedRef.current) {
        repoUrlInitializedRef.current = true;
        setRepoUrlInput(data.vcsRepoUrl);
      }
      setSelectedPath((prev) => prev || data.files[0]?.path || "");
    }
  }, [projectId, router]);

  const loadFile = useCallback(
    async (filePath: string) => {
      if (!projectId || !filePath) return;
      const [fileRes, diffRes] = await Promise.all([
        fetch(`/api/projects/${encodeURIComponent(projectId)}/file?path=${encodeURIComponent(filePath)}`),
        fetch(`/api/projects/${encodeURIComponent(projectId)}/diffs?path=${encodeURIComponent(filePath)}`),
      ]);
      if (fileRes.ok) {
        const d = await fileRes.json();
        setFileContent(d.content || "");
        setDraftContent(d.content || "");
      }
      if (diffRes.ok) {
        const d = await diffRes.json();
        setFileDiffs(d.diffs || []);
      }
    },
    [projectId]
  );

  useEffect(() => {
    (async () => {
      const meRes = await fetch("/api/auth/me");
      const meData = await meRes.json();
      if (!meData.authenticated) {
        router.replace("/login");
        return;
      }
      setUser(meData.user);
      await fetchRun();
      setLoading(false);
    })();
  }, [fetchRun, router]);

  useEffect(() => {
    if (selectedPath) {
      void loadFile(selectedPath);
    }
  }, [selectedPath, loadFile]);

  // Clean REST polling keyed on primitive runStatus (prevents timer churn on every render)
  // and pauses automatically while the browser tab is hidden to save Vercel compute & DB load.
  const runStatus = run?.status;
  useEffect(() => {
    if (!runStatus || !ACTIVE_POLL_STATUSES.has(runStatus)) return;
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void fetchRun();
    }, 3000);
    const onVisibility = () => {
      if (!document.hidden) void fetchRun();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [runStatus, fetchRun]);

  const handleApprove = async () => {
    setApproving(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/approve`, { method: "POST" });
      const data = await res.json();
      if (res.ok) {
        toast("Specs approved — durable DAG synthesis started!", "success");
        await fetchRun();
      } else {
        toast(data.error || "Approval failed.", "error");
      }
    } finally {
      setApproving(false);
    }
  };

  const handleCancel = async () => {
    const res = await fetch(`/api/projects/${projectId}/cancel`, { method: "POST" });
    if (res.ok) {
      toast("Run cancelled.", "warning");
      await fetchRun();
    }
  };

  const handleReviseSpecs = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!specFeedback.trim()) return;
    setRevising(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/revise-specs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ feedback: specFeedback.trim() }),
      });
      const data = await res.json();
      if (res.ok) {
        toast(`Specs revised (${data.modifiedFiles?.length || 0} docs updated).`, "success");
        setSpecFeedback("");
        await fetchRun();
        if (selectedPath) await loadFile(selectedPath);
      } else {
        toast(data.error || "Spec revision failed.", "error");
      }
    } finally {
      setRevising(false);
    }
  };

  const handleSaveInlineEdit = async () => {
    if (!selectedPath) return;
    setSavingFile(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/file`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: selectedPath, content: draftContent }),
      });
      if (res.ok) {
        toast(`Saved '${selectedPath}' and recorded unified diff.`, "success");
        setFileContent(draftContent);
        setEditorMode("view");
        await fetchRun();
        await loadFile(selectedPath);
      } else {
        const d = await res.json().catch(() => ({}));
        toast(d.error || "Failed to save file.", "error");
      }
    } finally {
      setSavingFile(false);
    }
  };

  const handleIterate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!iterateInstruction.trim()) return;
    setIterating(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/iterate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ instruction: iterateInstruction.trim(), createPr: iteratePr }),
      });
      const data = await res.json();
      if (res.ok) {
        toast("Surgical follow-up iteration started!", "success");
        setIterateInstruction("");
        await fetchRun();
      } else {
        toast(data.error || "Iteration failed.", "error");
      }
    } finally {
      setIterating(false);
    }
  };

  const handleVerify = async () => {
    setVerifying(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/verify`, { method: "POST" });
      const data = await res.json();
      if (res.ok) {
        toast("Verification scorecard updated.", "success");
        await fetchRun();
      } else {
        toast(data.error || "Verification failed.", "error");
      }
    } finally {
      setVerifying(false);
    }
  };

  const handleCreatePr = async () => {
    if (!repoUrlInput.trim()) {
      toast("Enter a GitHub repository URL first.", "warning");
      return;
    }
    setPushingPr(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/pr`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ repoUrl: repoUrlInput.trim(), openPullRequest: true }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        toast(data.message || "Pull Request created!", "success");
        await fetchRun();
      } else {
        toast(data.message || data.error || "GitHub PR delivery failed.", "error");
      }
    } finally {
      setPushingPr(false);
    }
  };

  if (loading || !run) {
    return (
      <div className="min-h-screen bg-[#F5F5F7] flex items-center justify-center text-sm text-[#6E6E73]">
        Loading workspace…
      </div>
    );
  }

  const isBusy = ACTIVE_POLL_STATUSES.has(run.status);

  return (
    <div className="min-h-screen bg-[#F5F5F7] text-[#1D1D1F]">
      <AppHeader user={user} activePage="project" />
      <ToastStack toasts={toasts} onDismiss={dismiss} />

      <main className="max-w-7xl mx-auto px-5 sm:px-6 py-7 space-y-6">
        {/* Top Summary Bar */}
        <section className="bg-white border border-black/[0.06] rounded-3xl p-5 sm:p-6 shadow-[0_2px_16px_rgba(0,0,0,0.04)] flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl sm:text-2xl font-semibold tracking-[-0.03em]">
                {run.projectName}
              </h1>
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold uppercase bg-[#F5F5F7] border border-black/[0.08] text-[#1D1D1F]">
                {run.status.replace(/_/g, " ")}
              </span>
              {isBusy && (
                <span className="text-xs text-[#0071E3] font-medium animate-pulse">
                  ● Workflow running…
                </span>
              )}
            </div>
            <p className="text-xs text-[#6E6E73]">
              {run.language} • {run.cloud} • {run.dbPlatform} • {run.files.length} files •{" "}
              {(run.costInfo.promptTokens + run.costInfo.completionTokens).toLocaleString()} tokens ($
              {run.costInfo.costUSD.toFixed(4)}
              {run.budgetUsd ? ` / $${run.budgetUsd.toFixed(2)} cap` : ""})
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {run.files.length > 0 && (
              <a
                href={`/api/projects/${projectId}/download`}
                className="px-4 py-2 rounded-full text-xs font-medium bg-[#F5F5F7] hover:bg-[#E8E8ED] text-[#1D1D1F] transition-colors"
              >
                Export .zip
              </a>
            )}
            {(isBusy || run.status === "AWAITING_APPROVAL") && user?.role !== "viewer" && (
              <button
                type="button"
                onClick={handleCancel}
                className="px-4 py-2 rounded-full text-xs font-medium bg-red-50 hover:bg-red-100 text-red-600 transition-colors cursor-pointer"
              >
                Cancel Run
              </button>
            )}
          </div>
        </section>

        {/* Human-in-the-Loop Approval Gate */}
        {run.status === "AWAITING_APPROVAL" && (
          <section className="bg-white border-2 border-[#0071E3]/30 rounded-3xl p-6 shadow-[0_6px_24px_rgba(0,113,227,0.08)] space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-[#1D1D1F]">
                  Architecture &amp; Spec Approval Gate
                </h2>
                <p className="text-xs text-[#6E6E73] mt-0.5">
                  Workflow is durably suspended at zero compute cost. Inspect specs, edit inline, or
                  request AI revisions before approving wave-by-wave code generation.
                </p>
              </div>
              <button
                type="button"
                disabled={approving || user?.role === "viewer"}
                onClick={handleApprove}
                className="px-6 py-2.5 rounded-full bg-[#0071E3] hover:bg-[#0077ED] text-white text-xs font-semibold shadow-xs transition-all disabled:opacity-50 cursor-pointer"
              >
                {approving ? "Resuming Workflow…" : "Approve & Synthesize Code"}
              </button>
            </div>

            <form onSubmit={handleReviseSpecs} className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={specFeedback}
                onChange={(e) => setSpecFeedback(e.target.value)}
                placeholder="Request AI spec revision (e.g., 'Add idempotency key column to invoices and switch auth to OIDC')..."
                className="flex-1 bg-[#FAFAFC] border border-[#D2D2D7] rounded-full px-4 py-2 text-xs focus:outline-none focus:bg-white focus:border-[#0071E3]"
              />
              <button
                type="submit"
                disabled={revising || !specFeedback.trim() || user?.role === "viewer"}
                className="px-4 py-2 rounded-full bg-[#1D1D1F] hover:bg-black text-white text-xs font-medium disabled:opacity-50 cursor-pointer"
              >
                {revising ? "Revising…" : "Revise Specs"}
              </button>
            </form>
          </section>
        )}

        {/* Planned Topological DAG Waves */}
        {run.contract && run.contract.waves.length > 0 && (
          <section className="bg-white border border-black/[0.06] rounded-3xl p-5 sm:p-6 shadow-[0_2px_16px_rgba(0,0,0,0.04)] space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#1D1D1F]">
                Contract-First DAG Synthesis Plan ({run.contract.waves.length} waves)
              </h2>
              <span className="text-xs font-mono text-[#6E6E73]">{run.contract.moduleName}</span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {run.contract.waves.map((wave, idx) => (
                <div
                  key={idx}
                  className="rounded-2xl bg-[#FAFAFC] border border-black/[0.06] p-3.5 space-y-2"
                >
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[#86868B]">
                    Wave {idx + 1}
                  </div>
                  <div className="space-y-1">
                    {wave.map((item) => {
                      const exists = run.files.some((f) => f.path === item.path);
                      return (
                        <button
                          key={item.path}
                          type="button"
                          onClick={() => exists && setSelectedPath(item.path)}
                          className="w-full text-left flex items-center justify-between gap-2 text-xs py-1 px-2 rounded-lg hover:bg-black/[0.04] cursor-pointer"
                        >
                          <span className="font-mono truncate text-[#1D1D1F]">{item.path}</span>
                          <span
                            className={`text-[10px] font-semibold shrink-0 ${
                              exists ? "text-emerald-700" : "text-[#86868B]"
                            }`}
                          >
                            {exists ? "✓" : item.role}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Verification Scorecard */}
        {run.verificationReport && (
          <VerificationScorecard
            scorecard={run.verificationReport}
            prUrl={run.prUrl}
            onOpenFile={(fp) => {
              setSelectedPath(fp);
              setEditorMode("view");
            }}
            onRunVerify={user?.role !== "viewer" ? handleVerify : undefined}
            verifying={verifying}
          />
        )}

        {/* Workspace Explorer + Code Viewer / Editor / Diffs */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* File Tree */}
          <div className="lg:col-span-4 bg-white border border-black/[0.06] rounded-3xl p-4 shadow-[0_2px_16px_rgba(0,0,0,0.04)] space-y-2 max-h-[600px] overflow-y-auto custom-scrollbar">
            <div className="px-2 py-1 text-xs font-semibold text-[#6E6E73] uppercase tracking-wider">
              Workspace Files ({run.files.length})
            </div>
            {run.files.length === 0 ? (
              <div className="p-6 text-center text-xs text-[#86868B]">
                Files will appear here as agents synthesize specs and code.
              </div>
            ) : (
              run.files.map((f) => (
                <button
                  key={f.path}
                  type="button"
                  onClick={() => {
                    setSelectedPath(f.path);
                    setEditorMode("view");
                  }}
                  className={`w-full text-left px-3 py-2 rounded-xl text-xs font-mono flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                    selectedPath === f.path
                      ? "bg-[#1D1D1F] text-white"
                      : "hover:bg-[#F5F5F7] text-[#1D1D1F]"
                  }`}
                >
                  <span className="truncate">{f.path}</span>
                  <span className="text-[10px] opacity-65 shrink-0">{f.role}</span>
                </button>
              ))
            )}
          </div>

          {/* Inspector */}
          <div className="lg:col-span-8 bg-white border border-black/[0.06] rounded-3xl p-5 shadow-[0_2px_16px_rgba(0,0,0,0.04)] space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black/[0.06] pb-3">
              <div className="font-mono text-xs font-semibold text-[#1D1D1F] truncate">
                {selectedPath || "Select a file"}
              </div>
              {selectedPath && (
                <div className="flex items-center gap-1.5">
                  {(["view", "edit", "diffs"] as const).map((tab) => (
                    <button
                      key={tab}
                      type="button"
                      disabled={tab === "edit" && user?.role === "viewer"}
                      onClick={() => setEditorMode(tab)}
                      className={`px-3 py-1 rounded-full text-xs font-medium capitalize transition-colors cursor-pointer disabled:opacity-40 ${
                        editorMode === tab
                          ? "bg-[#1D1D1F] text-white"
                          : "bg-[#F5F5F7] text-[#6E6E73] hover:text-[#1D1D1F]"
                      }`}
                    >
                      {tab === "diffs" ? `Diffs (${fileDiffs.length})` : tab}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {editorMode === "view" && (
              <pre className="text-xs font-mono leading-relaxed overflow-auto max-h-[520px] p-4 rounded-2xl bg-[#FAFAFC] border border-black/[0.05] text-[#1D1D1F] custom-scrollbar whitespace-pre-wrap">
                {fileContent || "Select a workspace file to inspect its generated source code."}
              </pre>
            )}

            {editorMode === "edit" && (
              <div className="space-y-3">
                <textarea
                  rows={20}
                  value={draftContent}
                  onChange={(e) => setDraftContent(e.target.value)}
                  className="w-full font-mono text-xs p-4 rounded-2xl bg-[#FAFAFC] border border-[#D2D2D7] focus:outline-none focus:bg-white focus:border-[#0071E3]"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setDraftContent(fileContent);
                      setEditorMode("view");
                    }}
                    className="px-4 py-2 rounded-full text-xs font-medium bg-[#F5F5F7] text-[#1D1D1F] cursor-pointer"
                  >
                    Discard
                  </button>
                  <button
                    type="button"
                    disabled={savingFile}
                    onClick={handleSaveInlineEdit}
                    className="px-5 py-2 rounded-full text-xs font-medium bg-[#0071E3] hover:bg-[#0077ED] text-white disabled:opacity-50 cursor-pointer"
                  >
                    {savingFile ? "Saving…" : "Save File & Record Diff"}
                  </button>
                </div>
              </div>
            )}

            {editorMode === "diffs" && <DiffViewer diffs={fileDiffs} />}
          </div>
        </section>

        {/* Surgical Follow-Up Iterations & GitHub PR Delivery */}
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <form
            onSubmit={handleIterate}
            className="bg-white border border-black/[0.06] rounded-3xl p-5 sm:p-6 shadow-[0_2px_16px_rgba(0,0,0,0.04)] space-y-3"
          >
            <h2 className="text-sm font-semibold text-[#1D1D1F]">Surgical Follow-Up Iteration</h2>
            <p className="text-xs text-[#6E6E73]">
              Add features, refactor endpoints, or harden logic without regenerating the whole project.
            </p>
            <textarea
              rows={3}
              value={iterateInstruction}
              onChange={(e) => setIterateInstruction(e.target.value)}
              placeholder="e.g. Add cursor pagination to GET /v1/invoices and add a unit test covering invalid cursors..."
              className="w-full bg-[#FAFAFC] border border-[#D2D2D7] rounded-2xl px-3.5 py-2.5 text-xs focus:outline-none focus:bg-white focus:border-[#0071E3]"
            />
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="flex items-center gap-2 text-xs text-[#6E6E73]">
                <input
                  type="checkbox"
                  checked={iteratePr}
                  onChange={(e) => setIteratePr(e.target.checked)}
                />
                Auto-push updated PR to GitHub
              </label>
              <button
                type="submit"
                disabled={iterating || isBusy || !iterateInstruction.trim() || user?.role === "viewer"}
                className="px-5 py-2 rounded-full bg-[#0071E3] hover:bg-[#0077ED] text-white text-xs font-medium disabled:opacity-50 cursor-pointer"
              >
                {iterating ? "Starting…" : "Apply Surgical Iteration"}
              </button>
            </div>
          </form>

          <div className="bg-white border border-black/[0.06] rounded-3xl p-5 sm:p-6 shadow-[0_2px_16px_rgba(0,0,0,0.04)] space-y-3">
            <h2 className="text-sm font-semibold text-[#1D1D1F]">GitHub Pull Request Delivery</h2>
            <p className="text-xs text-[#6E6E73]">
              Commits all generated files atomically to branch{" "}
              <code className="font-mono">valkyrie/{run.projectId}</code> via GitHub Git Data API (no
              git binary required).
            </p>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="url"
                value={repoUrlInput}
                onChange={(e) => setRepoUrlInput(e.target.value)}
                placeholder="https://github.com/owner/repo"
                className="flex-1 bg-[#FAFAFC] border border-[#D2D2D7] rounded-full px-4 py-2 text-xs focus:outline-none focus:bg-white focus:border-[#0071E3]"
              />
              <button
                type="button"
                disabled={pushingPr || run.files.length === 0 || user?.role === "viewer"}
                onClick={handleCreatePr}
                className="px-5 py-2 rounded-full bg-[#1D1D1F] hover:bg-black text-white text-xs font-medium disabled:opacity-50 cursor-pointer"
              >
                {pushingPr ? "Pushing PR…" : "Push & Open PR"}
              </button>
            </div>
            {isSafeHttpsUrl(run.prUrl) && (
              <a
                href={run.prUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-block text-xs font-medium text-[#0071E3] hover:underline"
              >
                Active Pull Request: {run.prUrl} →
              </a>
            )}
          </div>
        </section>

        {/* Agent Telemetry Log Stream */}
        <section className="bg-white border border-black/[0.06] rounded-3xl p-5 sm:p-6 shadow-[0_2px_16px_rgba(0,0,0,0.04)] space-y-3">
          <h2 className="text-sm font-semibold text-[#1D1D1F]">
            Agent Execution Telemetry ({run.logs.length})
          </h2>
          <div className="space-y-1.5 max-h-72 overflow-y-auto custom-scrollbar font-mono text-xs">
            {run.logs.map((log, i) => {
              const tone =
                log.type === "error"
                  ? "text-red-600"
                  : log.type === "warning"
                    ? "text-amber-700"
                    : log.type === "success"
                      ? "text-emerald-700"
                      : "text-[#1D1D1F]";
              return (
                <div key={i} className="flex items-start gap-2.5 py-1 border-b border-black/[0.04]">
                  <span className="text-[10px] text-[#86868B] shrink-0 mt-0.5">
                    {new Date(log.timestamp).toLocaleTimeString()}
                  </span>
                  <span className="font-semibold text-[#0071E3] shrink-0">[{log.agent}]</span>
                  <span className={`break-words ${tone}`}>{log.message}</span>
                </div>
              );
            })}
          </div>
        </section>
      </main>
    </div>
  );
}
