"use client";

import React, { useState, useEffect, useRef } from "react";
import { useParams, useRouter } from "next/navigation";
import { ORCHESTRATOR_URL } from "@/lib/config";
import { getUserSession, sanitizeExternalUrl, sanitizeMarkdownHref, type UserSession } from "@/lib/auth";
import { useToast, ToastStack, ConfirmDialog } from "@/components/AppleFeedback";
import { DiffViewer, type FileDiffRecord } from "@/components/DiffViewer";
import { VerificationScorecard, type VerificationScorecardData } from "@/components/VerificationScorecard";

interface LogMessage {
  timestamp: string;
  agent: string;
  message: string;
  type: "info" | "success" | "warning" | "error";
}

interface Milestone {
  name: string;
  status: "idle" | "running" | "success" | "failed";
}

interface ContractWaveFile {
  path: string;
  description: string;
  role: string;
  dependsOn: string[];
}

interface ProjectData {
  projectId: string;
  projectName: string;
  description: string;
  language: string;
  cloud: string;
  projectScope?: "small" | "medium" | "large";
  vcsRepoUrl: string | null;
  prUrl?: string | null;
  budgetUsd?: number | null;
  createdAt: string;
  status: string;
  costInfo?: {
    promptTokens: number;
    completionTokens: number;
    costUSD: number;
  };
  contract?: {
    moduleName: string;
    sharedContracts: string;
    waves: ContractWaveFile[][];
  } | null;
  verificationReport?: VerificationScorecardData | null;
  checkpoint?: {
    phase: string;
    completedWaves: number[];
    completedFiles: string[];
    updatedAt: string;
  } | null;
  files: Array<{ path: string; size: number; tokens?: number; costUSD?: number }>;
}

type FileCategoryKey = "specs" | "source" | "tests" | "infra";

interface FileGroup {
  key: FileCategoryKey;
  label: string;
  badgeClass: string;
  files: ProjectData["files"];
}

function categorizeWorkspaceFiles(files: ProjectData["files"]): FileGroup[] {
  const groups: Record<FileCategoryKey, ProjectData["files"]> = {
    specs: [],
    source: [],
    tests: [],
    infra: []
  };

  for (const file of files) {
    const lower = file.path.toLowerCase();
    const base = lower.split("/").pop() || lower;
    if (
      lower.startsWith("docs/") ||
      lower.startsWith("data/") ||
      base === "readme.md" ||
      base === "license" ||
      base === "license.md" ||
      lower.endsWith(".md")
    ) {
      groups.specs.push(file);
    } else if (
      lower.includes("_test.") ||
      lower.includes(".test.") ||
      lower.includes(".spec.") ||
      lower.startsWith("tests/") ||
      lower.includes("/__tests__/") ||
      base.startsWith("test_")
    ) {
      groups.tests.push(file);
    } else if (
      base === "dockerfile" ||
      base.startsWith("docker-compose") ||
      lower.startsWith("k8s/") ||
      lower.startsWith("terraform/") ||
      lower.startsWith(".github/") ||
      base === "makefile" ||
      base === "package.json" ||
      base === "package-lock.json" ||
      base === "tsconfig.json" ||
      base === "go.mod" ||
      base === "go.sum" ||
      base === "requirements.txt" ||
      base === "pyproject.toml" ||
      base === "pom.xml" ||
      base === "cmakelists.txt" ||
      lower.endsWith(".csproj") ||
      lower.endsWith(".yml") ||
      lower.endsWith(".yaml") ||
      lower.endsWith(".toml") ||
      base.startsWith(".env")
    ) {
      groups.infra.push(file);
    } else {
      groups.source.push(file);
    }
  }

  const ordered: FileGroup[] = [
    { key: "specs", label: "Specs & Contracts", badgeClass: "bg-indigo-50 text-indigo-700 border-indigo-200/80", files: groups.specs },
    { key: "source", label: "Source Code", badgeClass: "bg-blue-50 text-[#0071E3] border-blue-200/80", files: groups.source },
    { key: "tests", label: "Tests", badgeClass: "bg-emerald-50 text-emerald-700 border-emerald-200/80", files: groups.tests },
    { key: "infra", label: "Infrastructure & Config", badgeClass: "bg-amber-50 text-amber-800 border-amber-200/80", files: groups.infra }
  ];

  return ordered.filter((g) => g.files.length > 0);
}

const MILESTONE_ORDER = [
  "Product Manager",
  "Software Architect",
  "Data Architect",
  "UI/UX Designer",
  "Developer Agent",
  "Security Architect",
  "Tech Writer",
  "QA Engineer (Runner)",
];

function deriveMilestonesFromStatus(status: string): Milestone[] {
  const statusToIndex: Record<string, number> = {
    PLANNING: 0,
    PM_PRD: 0,
    ARCHITECTING: 1,
    DATA_DB: 2,
    UI_DESIGN: 3,
    AWAITING_APPROVAL: 4,
    GENERATING: 4,
    AUDITING: 5,
    DOCUMENTING: 6,
    QA_LOOP: 7,
    ACTIVE: 8,
    COMPLETED: 8,
  };

  const activeIdx = statusToIndex[status];
  if (activeIdx === undefined) {
    return MILESTONE_ORDER.map((name, idx) => ({
      name,
      status: status === "FAILED" && idx === 0 ? "failed" : "idle",
    }));
  }

  return MILESTONE_ORDER.map((name, idx) => {
    if (status === "AWAITING_APPROVAL") {
      return { name, status: idx < 4 ? "success" : "idle" };
    }
    if (activeIdx >= MILESTONE_ORDER.length) {
      return { name, status: "success" };
    }
    if (idx < activeIdx) return { name, status: "success" };
    if (idx === activeIdx) return { name, status: "running" };
    return { name, status: "idle" };
  });
}

function renderFormattedInlineText(text: string): React.ReactNode {
  const tokenRegex = /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*|\[([^\]]+)\]\(([^)]+)\)/g;
  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }

    if (match[1] !== undefined) {
      nodes.push(
        <code
          key={`inline-${keyIdx++}`}
          className="px-1.5 py-0.5 rounded-md bg-[#F5F5F7] text-[#0071E3] font-mono text-[11px] border border-black/[0.06]"
        >
          {match[1]}
        </code>
      );
    } else if (match[2] !== undefined) {
      nodes.push(
        <strong key={`inline-${keyIdx++}`} className="font-semibold text-[#1D1D1F]">
          {match[2]}
        </strong>
      );
    } else if (match[3] !== undefined) {
      nodes.push(
        <em key={`inline-${keyIdx++}`} className="italic text-[#424245]">
          {match[3]}
        </em>
      );
    } else if (match[4] !== undefined && match[5] !== undefined) {
      const safeHref = sanitizeMarkdownHref(match[5]);
      if (safeHref) {
        nodes.push(
          <a
            key={`inline-${keyIdx++}`}
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[#0071E3] underline underline-offset-2 hover:text-[#0077ED]"
          >
            {match[4]}
          </a>
        );
      } else {
        nodes.push(match[4]);
      }
    }

    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return <span>{nodes}</span>;
}

const SimpleMarkdownView = React.memo(function SimpleMarkdownView({ content }: { content: string }) {
  const lines = content.split(/\r?\n/);
  const elements: React.ReactNode[] = [];

  let inCodeBlock = false;
  let codeBlockLang = "";
  let codeBlockLines: string[] = [];
  let inTable = false;
  let tableHeader: string[] = [];
  let tableRows: string[][] = [];

  const flushCodeBlock = (key: string | number) => {
    if (codeBlockLines.length > 0) {
      elements.push(
        <div key={`code-${key}`} className="my-4 rounded-2xl border border-black/[0.08] bg-[#FAFAFC] overflow-hidden">
          {codeBlockLang && (
            <div className="px-4 py-2 bg-[#F5F5F7] border-b border-black/[0.06] text-[10px] font-mono font-semibold text-[#6E6E73] uppercase tracking-wider flex justify-between items-center">
              <span>{codeBlockLang}</span>
              <span className="text-[#86868B] font-sans font-normal">{codeBlockLines.length} lines</span>
            </div>
          )}
          <pre className="p-4 font-mono text-xs text-[#1D1D1F] overflow-x-auto whitespace-pre leading-relaxed">
            <code>{codeBlockLines.join("\n")}</code>
          </pre>
        </div>
      );
      codeBlockLines = [];
    }
    inCodeBlock = false;
    codeBlockLang = "";
  };

  const flushTable = (key: string | number) => {
    if (tableHeader.length > 0 || tableRows.length > 0) {
      elements.push(
        <div key={`table-${key}`} className="my-4 overflow-x-auto rounded-2xl border border-black/[0.08] bg-white">
          <table className="w-full text-left text-xs text-[#424245]">
            {tableHeader.length > 0 && (
              <thead className="bg-[#F5F5F7] text-[#1D1D1F] border-b border-black/[0.06] font-semibold">
                <tr>
                  {tableHeader.map((th, i) => (
                    <th key={i} className="px-4 py-2.5 font-semibold">{th.trim()}</th>
                  ))}
                </tr>
              </thead>
            )}
            <tbody className="divide-y divide-black/[0.06]">
              {tableRows.map((row, rIdx) => (
                <tr key={rIdx} className="hover:bg-[#FAFAFC] transition-colors">
                  {row.map((cell, cIdx) => (
                    <td key={cIdx} className="px-4 py-2.5">{renderFormattedInlineText(cell.trim())}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      tableHeader = [];
      tableRows = [];
    }
    inTable = false;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (line.trim().startsWith("```")) {
      if (inCodeBlock) {
        flushCodeBlock(i);
      } else {
        if (inTable) flushTable(i);
        inCodeBlock = true;
        codeBlockLang = line.trim().replace(/^```/, "").trim();
      }
      continue;
    }

    if (inCodeBlock) {
      codeBlockLines.push(line);
      continue;
    }

    if (line.trim().startsWith("|") && line.trim().endsWith("|")) {
      const cells = line.trim().split("|").slice(1, -1);
      if (cells.every(c => /^[\s\-:]+$/.test(c))) {
        continue;
      }
      if (!inTable) {
        inTable = true;
        tableHeader = cells;
      } else {
        tableRows.push(cells);
      }
      continue;
    } else if (inTable) {
      flushTable(i);
    }

    if (line.startsWith("# ")) {
      elements.push(
        <h1 key={i} className="text-xl font-semibold tracking-[-0.02em] text-[#1D1D1F] mt-6 mb-3 pb-2 border-b border-black/[0.08]">
          {line.replace("# ", "")}
        </h1>
      );
    } else if (line.startsWith("## ")) {
      elements.push(
        <h2 key={i} className="text-base font-semibold tracking-[-0.015em] text-[#1D1D1F] mt-5 mb-2">
          {line.replace("## ", "")}
        </h2>
      );
    } else if (line.startsWith("### ")) {
      elements.push(
        <h3 key={i} className="text-sm font-semibold text-[#1D1D1F] mt-4 mb-1.5">
          {line.replace("### ", "")}
        </h3>
      );
    } else if (line.startsWith("> [!NOTE]") || line.startsWith("> [!IMPORTANT]") || line.startsWith("> [!TIP]") || line.startsWith("> [!WARNING]")) {
      const type = line.includes("IMPORTANT") ? "IMPORTANT" : line.includes("WARNING") ? "WARNING" : line.includes("TIP") ? "TIP" : "NOTE";
      const colorMap = {
        NOTE: "border-blue-200 bg-blue-50/70 text-blue-900",
        IMPORTANT: "border-indigo-200 bg-indigo-50/70 text-indigo-900",
        TIP: "border-emerald-200 bg-emerald-50/70 text-emerald-900",
        WARNING: "border-amber-200 bg-amber-50/70 text-amber-900"
      };
      elements.push(
        <div key={i} className={`my-3 p-3.5 rounded-2xl border ${colorMap[type]} font-sans text-xs leading-relaxed`}>
          <div className="font-semibold text-[10px] uppercase tracking-wider mb-1">
            {type}
          </div>
          <div>{renderFormattedInlineText(line.replace(/^>\s*\[![A-Z]+\]\s*/, ""))}</div>
        </div>
      );
    } else if (line.trim().startsWith("- ") || line.trim().startsWith("* ")) {
      elements.push(
        <li key={i} className="ml-4 list-disc text-xs text-[#424245] my-1 leading-relaxed">
          {renderFormattedInlineText(line.trim().replace(/^[\-\*]\s*/, ""))}
        </li>
      );
    } else if (/^\d+\.\s/.test(line.trim())) {
      elements.push(
        <li key={i} className="ml-4 list-decimal text-xs text-[#424245] my-1 leading-relaxed">
          {renderFormattedInlineText(line.trim().replace(/^\d+\.\s*/, ""))}
        </li>
      );
    } else if (line.trim() === "") {
      elements.push(<div key={i} className="h-2" />);
    } else {
      elements.push(
        <p key={i} className="text-xs text-[#424245] my-1.5 leading-relaxed font-sans">
          {renderFormattedInlineText(line)}
        </p>
      );
    }
  }

  if (inCodeBlock) flushCodeBlock("end");
  if (inTable) flushTable("end");

  return <div className="space-y-1 font-sans">{elements}</div>;
});

export default function RunPipeline() {
  const router = useRouter();
  const { id } = useParams();
  const [useCache, setUseCache] = useState(true);
  const [user, setUser] = useState<UserSession | null>(null);
  const [projectData, setProjectData] = useState<ProjectData | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [fileSearch, setFileSearch] = useState("");
  const [dagExpanded, setDagExpanded] = useState(false);
  const [logFilter, setLogFilter] = useState<"all" | "errors" | "tools" | "developer" | "security" | "qa">("all");
  const [logSearch, setLogSearch] = useState("");
  const [downloadingZip, setDownloadingZip] = useState(false);
  const [confirmAction, setConfirmAction] = useState<"restart" | "cancel" | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const { toasts, toast, dismiss } = useToast();
  
  const logsContainerRef = useRef<HTMLDivElement | null>(null);
  const [autoScroll, setAutoScroll] = useState(true);
  const [copied, setCopied] = useState(false);

  const handleCopyLogs = () => {
    const formattedLogs = logs.map(l => `[${l.timestamp}] [${l.agent}] ${l.message}`).join("\n");
    if (navigator.clipboard) {
      navigator.clipboard.writeText(formattedLogs);
      setCopied(true);
      toast("Copied live logs to clipboard.", "success");
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const handleCopyCloneCommand = (repoUrl: string) => {
    const cmd = `git clone ${repoUrl}`;
    if (navigator.clipboard) {
      navigator.clipboard.writeText(cmd);
      toast("Copied git clone command to clipboard.", "success");
    }
  };

  const handleDownloadZip = async () => {
    const token = localStorage.getItem("token");
    if (!token || !id) return;
    setDownloadingZip(true);
    try {
      const res = await fetch(`${ORCHESTRATOR_URL}/api/projects/${id}/download`, {
        headers: { "Authorization": `Bearer ${token}` }
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        toast(err.error || "Failed to build workspace ZIP archive.", "error");
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const safeName = (projectData?.projectName || String(id))
        .replace(/[^a-zA-Z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "") || String(id);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${safeName}.zip`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      toast(`Downloaded ${safeName}.zip`, "success");
    } catch (err) {
      console.error("Error downloading workspace ZIP:", err);
      toast("Network error while downloading workspace archive.", "error");
    } finally {
      setDownloadingZip(false);
    }
  };

  useEffect(() => {
    const session = getUserSession();
    if (!session) {
      router.push("/login");
      return;
    }
    setUser(session);
  }, [router]);

  const handleLogout = () => {
    localStorage.removeItem("token");
    router.push("/login");
  };

  const handleRestartClick = () => {
    if (user?.role === "viewer") {
      toast("Permission Denied: Viewers cannot trigger swarm pipeline restarts.", "error");
      return;
    }
    if (!id) return;
    setConfirmAction("restart");
  };

  const handleCancelClick = () => {
    if (user?.role === "viewer") {
      toast("Permission Denied: Viewers cannot cancel active swarms.", "error");
      return;
    }
    if (!id) return;
    setConfirmAction("cancel");
  };

  const executeConfirmedAction = async () => {
    if (!id || !confirmAction) return;
    const token = localStorage.getItem("token");
    setActionBusy(true);
    try {
      if (confirmAction === "restart") {
        const response = await fetch(`${ORCHESTRATOR_URL}/api/projects/${id}/restart`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${token}`
          },
          body: JSON.stringify({ useCache })
        });
        if (response.ok) {
          setConfirmAction(null);
          window.location.reload();
        } else {
          const errData = await response.json();
          toast(errData.error || "Failed to restart pipeline.", "error");
        }
      } else {
        const response = await fetch(`${ORCHESTRATOR_URL}/api/projects/${id}/cancel`, {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${token}`
          }
        });
        if (response.ok) {
          setConfirmAction(null);
          toast("Pipeline cancellation request submitted.", "info");
        } else {
          const errData = await response.json();
          toast(errData.error || "Failed to cancel pipeline.", "error");
        }
      }
    } catch (err) {
      console.error("Error executing pipeline action:", err);
      toast("Network error communicating with orchestrator.", "error");
    } finally {
      setActionBusy(false);
    }
  };

  const [milestones, setMilestones] = useState<Milestone[]>(
    MILESTONE_ORDER.map((name, idx) => ({ name, status: idx === 0 ? "running" : "idle" }))
  );

  const [logs, setLogs] = useState<LogMessage[]>([
    {
      timestamp: "",
      agent: "System",
      message: "Awaiting real-time pipeline connection...",
      type: "info",
    },
  ]);

  const [activeFile, setActiveFile] = useState<{ path: string; content: string; size: number; tokens?: number; costUSD?: number } | null>(null);
  const [loadingFile, setLoadingFile] = useState(false);
  const [copiedFile, setCopiedFile] = useState(false);
  const [approving, setApproving] = useState(false);
  const [viewMode, setViewMode] = useState<"rendered" | "raw" | "edit" | "diffs">("rendered");
  const [editedContent, setEditedContent] = useState("");
  const [savingFile, setSavingFile] = useState(false);
  const [fileDiffs, setFileDiffs] = useState<FileDiffRecord[]>([]);
  const [loadingDiffs, setLoadingDiffs] = useState(false);

  // Follow-up iteration, spec revision, PR creation, and checkpoint resume state
  const [iterationPrompt, setIterationPrompt] = useState("");
  const [iterationPushPr, setIterationPushPr] = useState(false);
  const [iterating, setIterating] = useState(false);
  const [specFeedback, setSpecFeedback] = useState("");
  const [revisingSpecs, setRevisingSpecs] = useState(false);
  const [creatingPr, setCreatingPr] = useState(false);
  const [resumingRun, setResumingRun] = useState(false);
  const [resumeBudgetInput, setResumeBudgetInput] = useState("");

  // Close file modal with Escape key
  useEffect(() => {
    if (!activeFile && !loadingFile) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setActiveFile(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeFile, loadingFile]);

  const fetchFileDiffs = async (filePath: string) => {
    const token = localStorage.getItem("token");
    if (!token || !id) return;
    setLoadingDiffs(true);
    try {
      const res = await fetch(`${ORCHESTRATOR_URL}/api/projects/${id}/diffs?path=${encodeURIComponent(filePath)}`, {
        headers: { "Authorization": `Bearer ${token}` }
      });
      if (res.ok) {
        const data = await res.json();
        setFileDiffs(Array.isArray(data.diffs) ? data.diffs : []);
      }
    } catch {
      setFileDiffs([]);
    } finally {
      setLoadingDiffs(false);
    }
  };

  const handleOpenFile = async (filePath: string) => {
    const token = localStorage.getItem("token");
    if (!token || !id) return;
    setLoadingFile(true);
    const isMarkdown = filePath.toLowerCase().endsWith(".md");
    setViewMode(isMarkdown ? "rendered" : "raw");
    setFileDiffs([]);
    try {
      const res = await fetch(`${ORCHESTRATOR_URL}/api/projects/${id}/file?path=${encodeURIComponent(filePath)}`, {
        headers: {
          "Authorization": `Bearer ${token}`
        }
      });
      if (res.ok) {
        const data = await res.json();
        const matched = projectData?.files?.find(f => f.path === filePath);
        setActiveFile({ path: data.path, content: data.content, size: data.size, tokens: matched?.tokens, costUSD: matched?.costUSD });
        setEditedContent(data.content || "");
        void fetchFileDiffs(filePath);
      } else {
        toast("Failed to load file content.", "error");
      }
    } catch (e: any) {
      toast("Error loading file content: " + e.message, "error");
    } finally {
      setLoadingFile(false);
    }
  };

  const handleSaveFileEdit = async () => {
    if (!activeFile || !id) return;
    const token = localStorage.getItem("token");
    if (!token) return;
    setSavingFile(true);
    try {
      const res = await fetch(`${ORCHESTRATOR_URL}/api/projects/${id}/file`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`
        },
        body: JSON.stringify({ path: activeFile.path, content: editedContent })
      });
      if (res.ok) {
        const data = await res.json();
        setActiveFile((prev) => prev ? { ...prev, content: editedContent, size: data.size ?? editedContent.length } : null);
        setViewMode(activeFile.path.toLowerCase().endsWith(".md") ? "rendered" : "raw");
        toast(`Saved edits to ${activeFile.path}.`, "success");
        void fetchFileDiffs(activeFile.path);
      } else {
        const err = await res.json().catch(() => ({}));
        toast(err.error || "Failed to save file changes.", "error");
      }
    } catch {
      toast("Network error while saving file.", "error");
    } finally {
      setSavingFile(false);
    }
  };

  const handleReviseSpecs = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!specFeedback.trim() || !id) return;
    const token = localStorage.getItem("token");
    if (!token) return;
    setRevisingSpecs(true);
    try {
      const res = await fetch(`${ORCHESTRATOR_URL}/api/projects/${id}/revise-specs`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`
        },
        body: JSON.stringify({ feedback: specFeedback.trim() })
      });
      if (res.ok) {
        toast("Software Architect is applying your specification revisions.", "success");
        setSpecFeedback("");
      } else {
        const err = await res.json().catch(() => ({}));
        toast(err.error || "Failed to request spec revision.", "error");
      }
    } catch {
      toast("Network error requesting specification revision.", "error");
    } finally {
      setRevisingSpecs(false);
    }
  };

  const handleIterate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!iterationPrompt.trim() || !id) return;
    const token = localStorage.getItem("token");
    if (!token) return;
    setIterating(true);
    try {
      const res = await fetch(`${ORCHESTRATOR_URL}/api/projects/${id}/iterate`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`
        },
        body: JSON.stringify({
          instruction: iterationPrompt.trim(),
          createPr: iterationPushPr
        })
      });
      if (res.ok) {
        setProjectData((prev) => prev ? { ...prev, status: "GENERATING" } : prev);
        setIterationPrompt("");
        toast("Surgical iteration started. Follow live tool edits in the console below.", "success");
      } else {
        const err = await res.json().catch(() => ({}));
        toast(err.error || "Failed to start iteration.", "error");
      }
    } catch {
      toast("Network error starting follow-up iteration.", "error");
    } finally {
      setIterating(false);
    }
  };

  const handleCreatePr = async () => {
    const token = localStorage.getItem("token");
    if (!token || !id) return;
    setCreatingPr(true);
    try {
      const res = await fetch(`${ORCHESTRATOR_URL}/api/projects/${id}/create-pr`, {
        method: "POST",
        headers: { "Authorization": `Bearer ${token}` }
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        if (data.prUrl) {
          setProjectData((prev) => prev ? { ...prev, prUrl: data.prUrl } : prev);
        }
        toast(data.message || "GitHub Pull Request created.", "success");
      } else {
        toast(data.error || "Failed to open GitHub Pull Request.", "error");
      }
    } catch {
      toast("Network error creating GitHub Pull Request.", "error");
    } finally {
      setCreatingPr(false);
    }
  };

  const handleResumeRun = async () => {
    const token = localStorage.getItem("token");
    if (!token || !id) return;
    setResumingRun(true);
    try {
      const res = await fetch(`${ORCHESTRATOR_URL}/api/projects/${id}/resume`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`
        },
        body: JSON.stringify({
          newBudgetUsd: resumeBudgetInput.trim() !== "" ? Number(resumeBudgetInput) : undefined
        })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setProjectData((prev) => prev ? { ...prev, status: "GENERATING" } : prev);
        toast(data.message || "Resumed pipeline from last saved wave checkpoint.", "success");
      } else {
        toast(data.error || "Failed to resume pipeline.", "error");
      }
    } catch {
      toast("Network error resuming pipeline.", "error");
    } finally {
      setResumingRun(false);
    }
  };

  const handleApprove = async () => {
    const token = localStorage.getItem("token");
    if (!token || !id) return;
    setApproving(true);
    try {
      const res = await fetch(`${ORCHESTRATOR_URL}/api/projects/${id}/approve`, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ useCache })
      });
      if (res.ok) {
        setProjectData(prev => prev ? { ...prev, status: "GENERATING" } : null);
        toast("Specifications approved. Launching contract-first DAG code synthesis.", "success");
      } else {
        const errData = await res.json().catch(() => ({}));
        toast(errData.error || "Failed to approve planning specifications.", "error");
      }
    } catch (e: any) {
      toast("Error approving planning specifications: " + e.message, "error");
    } finally {
      setApproving(false);
    }
  };

  const handleLogsScroll = () => {
    const container = logsContainerRef.current;
    if (!container) return;
    const isAtBottom = container.scrollHeight - container.scrollTop - container.clientHeight <= 40;
    setAutoScroll(isAtBottom);
  };

  const scrollToBottom = () => {
    if (logsContainerRef.current) {
      logsContainerRef.current.scrollTop = logsContainerRef.current.scrollHeight;
      setAutoScroll(true);
    }
  };

  useEffect(() => {
    if (autoScroll && logsContainerRef.current) {
      logsContainerRef.current.scrollTop = logsContainerRef.current.scrollHeight;
    }
  }, [logs, autoScroll]);

  useEffect(() => {
    // Set active mount time on client
    setLogs([
      {
        timestamp: new Date().toLocaleTimeString(),
        agent: "System",
        message: "Awaiting real-time pipeline connection...",
        type: "info",
      }
    ]);
  }, []);

  useEffect(() => {
    if (!id) return;
    const token = localStorage.getItem("token");
    if (!token) return;

    const TERMINAL_STATUSES = new Set(["ACTIVE", "FAILED", "CANCELLED", "COMPLETED"]);
    let isTerminal = false;
    let sseConnected = false;
    let pollTimeout: ReturnType<typeof setTimeout> | null = null;
    let activeController: AbortController | null = null;
    let cancelled = false;

    const scheduleNextPoll = () => {
      if (cancelled || isTerminal) return;
      if (pollTimeout) clearTimeout(pollTimeout);
      const delayMs = sseConnected ? 5000 : 2000;
      pollTimeout = setTimeout(() => {
        if (!document.hidden) {
          void fetchRunState();
        } else {
          scheduleNextPoll();
        }
      }, delayMs);
    };

    // Helper to fetch latest run state via REST
    const fetchRunState = async () => {
      try {
        activeController = new AbortController();
        const res = await fetch(`${ORCHESTRATOR_URL}/api/projects/${id}/run`, {
          headers: {
            "Authorization": `Bearer ${token}`
          },
          signal: activeController.signal
        });
        if (res.ok) {
          const data = await res.json();
          setProjectData({
            projectId: data.projectId,
            projectName: data.projectName,
            description: data.description || "",
            language: data.language || "",
            cloud: data.cloud || "",
            projectScope: data.projectScope || "medium",
            vcsRepoUrl: data.vcsRepoUrl || null,
            prUrl: data.prUrl || null,
            budgetUsd: data.budgetUsd ?? null,
            createdAt: data.createdAt || "",
            status: data.status || "",
            costInfo: data.costInfo || { promptTokens: 0, completionTokens: 0, costUSD: 0 },
            contract: data.contract || null,
            verificationReport: data.verificationReport || null,
            checkpoint: data.checkpoint || null,
            files: data.files || []
          });
          if (data.logs && Array.isArray(data.logs) && data.logs.length > 0) {
            setLogs(prev => {
              const incoming = data.logs as LogMessage[];
              if (
                prev.length === incoming.length &&
                prev[prev.length - 1]?.message === incoming[incoming.length - 1]?.message &&
                prev[prev.length - 1]?.timestamp === incoming[incoming.length - 1]?.timestamp
              ) {
                return prev;
              }
              return incoming;
            });
          }
          if (data.status) {
            if (TERMINAL_STATUSES.has(data.status)) {
              isTerminal = true;
            }
            setMilestones(deriveMilestonesFromStatus(data.status));
          }
        }
      } catch (e: any) {
        if (e?.name !== "AbortError") {
          console.error("Error fetching run state via REST:", e);
        }
      } finally {
        scheduleNextPoll();
      }
    };

    // Immediate REST fetch on page load
    void fetchRunState();

    // Connect to SSE stream passing OAuth token in query params
    const eventSource = new EventSource(`${ORCHESTRATOR_URL}/api/projects/${id}/stream?token=${encodeURIComponent(token)}`);

    eventSource.onopen = () => {
      sseConnected = true;
    };

    eventSource.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data.error) {
          console.error(data.error);
          return;
        }

        if (data.status) {
          setProjectData(prev => prev ? { ...prev, status: data.status } : prev);
          if (TERMINAL_STATUSES.has(data.status)) {
            isTerminal = true;
            if (pollTimeout) clearTimeout(pollTimeout);
          }
          if (!data.milestones || data.milestones.length === 0) {
            setMilestones(deriveMilestonesFromStatus(data.status));
          }
        }

        if (data.milestones && data.milestones.length > 0) {
          setMilestones(data.milestones.map((m: any) => ({
            name: m.role,
            status: m.status
          })));
        }

        if (data.logs && Array.isArray(data.logs) && data.logs.length > 0) {
          setLogs(data.logs);
        }
      } catch (err) {
        console.error("Error parsing SSE data:", err);
      }
    };

    eventSource.onerror = (err) => {
      sseConnected = false;
      console.error("EventSource connection issue, relying on REST polling:", err);
    };

    return () => {
      cancelled = true;
      if (activeController) activeController.abort();
      if (pollTimeout) clearTimeout(pollTimeout);
      eventSource.close();
    };
  }, [id]);

  const isViewer = user?.role === "viewer";
  const dbDocPath = projectData?.files?.find(
    f => f.path.toLowerCase() === "data/database.md" || f.path.toLowerCase() === "docs/database.md"
  )?.path;
  const contractDocPath = projectData?.files?.find(
    f => f.path.toLowerCase() === "docs/contract.json"
  )?.path;

  const safeRepoUrl = sanitizeExternalUrl(projectData?.vcsRepoUrl);
  const totalRunTokens = (projectData?.costInfo?.promptTokens || 0) + (projectData?.costInfo?.completionTokens || 0);
  const totalRunCostUSD = projectData?.costInfo?.costUSD || 0;
  const existingFileSet = new Set((projectData?.files || []).map((f) => f.path));

  const filteredWorkspaceFiles = (projectData?.files || []).filter((f) =>
    !fileSearch.trim() || f.path.toLowerCase().includes(fileSearch.trim().toLowerCase())
  );
  const categorizedFiles = categorizeWorkspaceFiles(filteredWorkspaceFiles);

  const filteredLogs = logs.filter((log) => {
    const agentLower = (log.agent || "").toLowerCase();
    const msgLower = (log.message || "").toLowerCase();
    const matchesQuery =
      !logSearch.trim() ||
      agentLower.includes(logSearch.trim().toLowerCase()) ||
      msgLower.includes(logSearch.trim().toLowerCase());
    if (!matchesQuery) return false;
    if (logFilter === "all") return true;
    if (logFilter === "errors") return log.type === "error" || log.type === "warning";
    if (logFilter === "tools") return msgLower.includes("[tool]") || msgLower.includes("tool") || agentLower.includes("tool");
    if (logFilter === "developer") return agentLower.includes("developer") || agentLower.includes("architect");
    if (logFilter === "security") return agentLower.includes("security");
    if (logFilter === "qa") return agentLower.includes("qa") || agentLower.includes("runner");
    return true;
  });

  const renderDagWaves = (waves: ContractWaveFile[][]) => (
    <div className="space-y-3">
      {waves.map((wave, waveIdx) => (
        <div key={waveIdx} className="rounded-2xl bg-[#FAFAFC] border border-black/[0.06] p-3.5 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[#0071E3]">
              Wave {waveIdx + 1}
            </span>
            <span className="text-[11px] text-[#86868B] font-mono">
              {wave.length} {wave.length === 1 ? "file" : "files"} in parallel
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {wave.map((node) => {
              const isGenerated = existingFileSet.has(node.path);
              return (
                <button
                  key={node.path}
                  type="button"
                  disabled={!isGenerated}
                  onClick={() => isGenerated && handleOpenFile(node.path)}
                  className={`text-left p-2.5 rounded-xl border transition-all ${
                    isGenerated
                      ? "bg-white border-black/[0.08] hover:border-[#0071E3]/40 cursor-pointer"
                      : "bg-white/60 border-dashed border-black/[0.08] cursor-default"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-medium text-[#1D1D1F] truncate">{node.path}</span>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-[#F5F5F7] text-[#6E6E73] shrink-0">
                      {node.role}
                    </span>
                  </div>
                  {node.description && (
                    <p className="text-[11px] text-[#6E6E73] mt-1 line-clamp-1">{node.description}</p>
                  )}
                  {node.dependsOn && node.dependsOn.length > 0 && (
                    <p className="text-[10px] text-[#86868B] font-mono mt-1 truncate">
                      depends on: {node.dependsOn.join(", ")}
                    </p>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );

  return (
    <div className="min-h-screen bg-[#F5F5F7] text-[#1D1D1F] font-sans">
      <ToastStack toasts={toasts} onDismiss={dismiss} />
      <ConfirmDialog
        open={confirmAction !== null}
        title={confirmAction === "restart" ? "Restart Multi-Agent Pipeline?" : "Cancel Active Swarm Run?"}
        description={
          confirmAction === "restart"
            ? "This will clear existing logs and re-execute the pipeline from the beginning."
            : "This will request immediate termination of the active swarm pipeline."
        }
        confirmLabel={confirmAction === "restart" ? "Restart Pipeline" : "Cancel Swarm"}
        destructive={confirmAction === "cancel"}
        busy={actionBusy}
        onConfirm={executeConfirmedAction}
        onCancel={() => setConfirmAction(null)}
      />
      {/* Frosted Apple Header */}
      <header className="border-b border-black/[0.06] bg-white/80 backdrop-blur-xl sticky top-0 z-50 py-3 sm:py-0 min-h-16 flex items-center">
        <div className="max-w-7xl w-full mx-auto px-6 flex flex-col sm:flex-row items-center justify-between gap-4">
          <a href="/" className="flex items-center space-x-2.5 self-start sm:self-center hover:opacity-80 transition-opacity">
            <img
              src="/valkyrie-logo.jpg"
              alt="Valkyrie Logo"
              className="w-8 h-8 rounded-xl object-cover shadow-sm ring-1 ring-black/[0.08]"
            />
            <span className="font-semibold text-lg tracking-[-0.02em] text-[#1D1D1F]">
              Valkyrie
            </span>
          </a>
          <nav className="flex flex-wrap items-center justify-start sm:justify-end gap-3 sm:gap-5 text-sm font-medium text-[#6E6E73] w-full sm:w-auto">
            <a href="/dashboard" className="hover:text-[#1D1D1F] transition-colors">Dashboard</a>
            {user?.role === "admin" && (
              <a href="/admin" className="hover:text-[#1D1D1F] transition-colors">Administration</a>
            )}
            <div className="hidden sm:block h-4 w-[1px] bg-black/[0.1]" />
            <label className="flex items-center space-x-2 text-xs font-medium text-[#1D1D1F] select-none cursor-pointer">
              <input
                type="checkbox"
                checked={useCache}
                onChange={(e) => setUseCache(e.target.checked)}
                className="rounded border-[#D2D2D7] accent-[#0071E3] disabled:opacity-50"
                disabled={isViewer}
              />
              <span>Use Cache</span>
            </label>
            <button
              onClick={handleRestartClick}
              className="px-3.5 py-1.5 text-xs rounded-full bg-[#0071E3] hover:bg-[#0077ED] text-white font-medium transition-all shadow-xs disabled:opacity-50 cursor-pointer"
              disabled={isViewer}
            >
              Restart Swarm
            </button>
            <button
              onClick={handleCancelClick}
              className="px-3.5 py-1.5 text-xs rounded-full bg-red-50 hover:bg-red-100 border border-red-200/80 text-red-600 font-medium transition-all disabled:opacity-50 cursor-pointer"
              disabled={isViewer}
            >
              Cancel
            </button>
            <div className="hidden sm:block h-4 w-[1px] bg-black/[0.1]" />
            {user && (
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-xs px-2.5 py-1 rounded-full bg-[#F5F5F7] border border-black/[0.06] text-[#1D1D1F] capitalize font-medium">
                  {user.username} ({user.role})
                </span>
                <button
                  onClick={handleLogout}
                  className="text-xs text-red-600 hover:text-red-700 font-medium transition-colors cursor-pointer"
                >
                  Sign Out
                </button>
              </div>
            )}
          </nav>
        </div>
      </header>

      {/* Grid Layout */}
      <main className="max-w-7xl mx-auto px-6 py-10 grid grid-cols-1 lg:grid-cols-3 gap-8">
        
        {/* Left Side: Milestones */}
        <section className="bg-white border border-black/[0.06] rounded-3xl p-6 sm:p-7 shadow-[0_2px_16px_rgba(0,0,0,0.04)] h-fit">
          <h2 className="text-lg font-semibold tracking-[-0.02em] text-[#1D1D1F] mb-6">Orchestration Progress</h2>
          
          <div className="space-y-5 relative">
            <div className="absolute left-[11px] top-3 bottom-3 w-[1.5px] bg-black/[0.08]" />
            
            {milestones.map((ms, index) => (
              <div key={index} className="flex items-start space-x-3.5 relative z-10">
                <div className={`w-6 h-6 rounded-full flex items-center justify-center border font-semibold text-xs shrink-0 transition-colors ${
                  ms.status === "success" 
                    ? "bg-emerald-50 border-emerald-500 text-emerald-700" 
                    : ms.status === "running"
                    ? "bg-[#0071E3] border-[#0071E3] text-white shadow-xs animate-pulse"
                    : ms.status === "failed"
                    ? "bg-red-50 border-red-500 text-red-600"
                    : "bg-white border-[#D2D2D7] text-[#86868B]"
                }`}>
                  {ms.status === "success" ? "✓" : index + 1}
                </div>
                <div>
                  <h3 className={`text-sm font-medium ${
                    ms.status === "running"
                      ? "text-[#0071E3] font-semibold"
                      : ms.status === "success"
                      ? "text-[#1D1D1F]"
                      : ms.status === "failed"
                      ? "text-red-600"
                      : "text-[#86868B]"
                  }`}>
                    {ms.name}
                  </h3>
                  <p className="text-[11px] text-[#86868B] capitalize">{ms.status}</p>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Right Side: Project Overview & SSE Agent Logs */}
        <section className="lg:col-span-2 space-y-6">
          {/* Project Specification & Repository Banner */}
          {projectData && (
            <div className="bg-white border border-black/[0.06] rounded-3xl p-6 sm:p-7 shadow-[0_2px_16px_rgba(0,0,0,0.04)] space-y-5">
              <div className="flex flex-wrap justify-between items-start gap-4 pb-4 border-b border-black/[0.06]">
                <div>
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h2 className="text-xl font-semibold tracking-[-0.02em] text-[#1D1D1F]">{projectData.projectName}</h2>
                    <span className="px-2.5 py-0.5 rounded-full text-xs font-mono font-medium bg-[#F5F5F7] text-[#1D1D1F] border border-black/[0.06]">
                      {projectData.language} • {projectData.cloud}
                    </span>
                    <span className="px-2.5 py-0.5 rounded-full text-xs font-medium bg-[#0071E3]/[0.08] text-[#0071E3] border border-[#0071E3]/15">
                      {projectData.projectScope === "small" ? "Small Scope (2–4 Files)" : projectData.projectScope === "large" ? "Large Scope (9–15 Files)" : "Medium Scope (5–8 Files)"}
                    </span>
                    {(totalRunTokens > 0 || totalRunCostUSD > 0) && (
                      <span
                        className="px-2.5 py-0.5 rounded-full text-xs font-mono font-medium bg-emerald-50 text-emerald-700 border border-emerald-200/80"
                        title={`Prompt: ${(projectData.costInfo?.promptTokens || 0).toLocaleString()} • Completion: ${(projectData.costInfo?.completionTokens || 0).toLocaleString()}`}
                      >
                        ${totalRunCostUSD.toFixed(4)} • {totalRunTokens.toLocaleString()} tok
                      </span>
                    )}
                  </div>
                  {projectData.createdAt && (
                    <p className="text-xs text-[#86868B] mt-1.5">
                      Created <span className="text-[#6E6E73] font-mono">{new Date(projectData.createdAt).toLocaleString()}</span>
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {projectData.files && projectData.files.length > 0 && (
                    <button
                      type="button"
                      onClick={handleDownloadZip}
                      disabled={downloadingZip}
                      className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-full bg-[#0071E3] hover:bg-[#0077ED] text-white text-xs font-medium transition-all shadow-xs disabled:opacity-50 cursor-pointer"
                      title="Download entire synthesized workspace as a ZIP archive"
                    >
                      <span>{downloadingZip ? "Archiving…" : "Download .zip"}</span>
                    </button>
                  )}

                  {safeRepoUrl && (
                    <>
                      <a
                        href={safeRepoUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-full bg-[#1D1D1F] hover:bg-[#333336] text-white text-xs font-medium transition-all shadow-xs cursor-pointer"
                      >
                        <svg className="w-3.5 h-3.5 fill-current" viewBox="0 0 24 24">
                          <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0024 12c0-6.63-5.37-12-12-12z" />
                        </svg>
                        <span>GitHub</span>
                      </a>
                      <button
                        type="button"
                        onClick={() => handleCopyCloneCommand(safeRepoUrl)}
                        className="px-3 py-1.5 rounded-full bg-[#F5F5F7] hover:bg-[#E8E8ED] border border-black/[0.06] text-[#1D1D1F] text-xs font-medium transition-colors cursor-pointer"
                        title="Copy git clone command"
                      >
                        Copy Clone
                      </button>
                      {!isViewer && (
                        <button
                          type="button"
                          onClick={handleCreatePr}
                          disabled={creatingPr}
                          className="px-3 py-1.5 rounded-full bg-indigo-50 hover:bg-indigo-100 border border-indigo-200/80 text-indigo-700 text-xs font-medium transition-colors disabled:opacity-50 cursor-pointer"
                          title="Push feature branch valkyrie/<projectId> and open a GitHub Pull Request"
                        >
                          {creatingPr ? "Opening PR…" : projectData.prUrl ? "Update PR" : "Open PR"}
                        </button>
                      )}
                      {sanitizeExternalUrl(projectData.prUrl) && (
                        <a
                          href={sanitizeExternalUrl(projectData.prUrl)!}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-3 py-1.5 rounded-full bg-emerald-50 hover:bg-emerald-100 border border-emerald-200/80 text-emerald-700 text-xs font-medium transition-colors"
                        >
                          View PR ↗
                        </a>
                      )}
                    </>
                  )}

                  {/* Documentation & License Quick-Access Pills */}
                  {projectData.files?.some(f => f.path.toUpperCase() === "LICENSE" || f.path.toLowerCase() === "license.md") && (
                    <button
                      onClick={() => handleOpenFile(projectData.files?.find(f => f.path.toUpperCase() === "LICENSE" || f.path.toLowerCase() === "license.md")?.path || "LICENSE")}
                      className="px-3 py-1.5 rounded-full bg-emerald-50 hover:bg-emerald-100 border border-emerald-200/80 text-emerald-700 text-xs font-medium transition-colors cursor-pointer"
                      title="View License"
                    >
                      License
                    </button>
                  )}

                  {projectData.files?.some(f => f.path.toLowerCase() === "readme.md") && (
                    <button
                      onClick={() => handleOpenFile("README.md")}
                      className="px-3 py-1.5 rounded-full bg-[#F5F5F7] hover:bg-[#E8E8ED] border border-black/[0.06] text-[#1D1D1F] text-xs font-medium transition-colors cursor-pointer"
                      title="View README manual"
                    >
                      README
                    </button>
                  )}

                  {projectData.files?.some(f => f.path.toLowerCase() === "docs/prd.md") && (
                    <button
                      onClick={() => handleOpenFile("docs/prd.md")}
                      className="px-3 py-1.5 rounded-full bg-blue-50 hover:bg-blue-100 border border-blue-200/80 text-[#0071E3] text-xs font-medium transition-colors cursor-pointer"
                      title="View PRD Specification"
                    >
                      PRD
                    </button>
                  )}

                  {projectData.files?.some(f => f.path.toLowerCase() === "docs/architecture.md") && (
                    <button
                      onClick={() => handleOpenFile("docs/architecture.md")}
                      className="px-3 py-1.5 rounded-full bg-indigo-50 hover:bg-indigo-100 border border-indigo-200/80 text-indigo-700 text-xs font-medium transition-colors cursor-pointer"
                      title="View Architecture Specification"
                    >
                      Architecture
                    </button>
                  )}

                  {contractDocPath && (
                    <button
                      onClick={() => handleOpenFile(contractDocPath)}
                      className="px-3 py-1.5 rounded-full bg-purple-50 hover:bg-purple-100 border border-purple-200/80 text-purple-700 text-xs font-medium transition-colors cursor-pointer"
                      title="View Architecture DAG Contract"
                    >
                      DAG Contract
                    </button>
                  )}

                  {dbDocPath && (
                    <button
                      onClick={() => handleOpenFile(dbDocPath)}
                      className="px-3 py-1.5 rounded-full bg-amber-50 hover:bg-amber-100 border border-amber-200/80 text-amber-800 text-xs font-medium transition-colors cursor-pointer"
                      title="View Database Schema"
                    >
                      Database
                    </button>
                  )}

                  {projectData.files?.some(f => f.path.toLowerCase() === "docs/api.md") && (
                    <button
                      onClick={() => handleOpenFile("docs/api.md")}
                      className="px-3 py-1.5 rounded-full bg-rose-50 hover:bg-rose-100 border border-rose-200/80 text-rose-700 text-xs font-medium transition-colors cursor-pointer"
                      title="View API Documentation"
                    >
                      API Docs
                    </button>
                  )}
                </div>
              </div>

              {/* Initial Prompt */}
              {projectData.description && (
                <div className="space-y-1.5">
                  <h3 className="text-xs font-medium text-[#86868B] uppercase tracking-wider">Initial Project Prompt</h3>
                  <div className="bg-[#FAFAFC] border border-black/[0.06] rounded-2xl p-4 text-xs text-[#424245] font-sans leading-relaxed whitespace-pre-wrap max-h-36 overflow-y-auto custom-scrollbar">
                    {projectData.description}
                  </div>
                </div>
              )}

              {/* Categorized Collapsible Workspace File Tree */}
              {projectData.files && projectData.files.length > 0 && (
                <div className="space-y-3">
                  <div className="flex flex-wrap justify-between items-center gap-2">
                    <h3 className="text-xs font-medium text-[#86868B] uppercase tracking-wider">
                      Synthesized Workspace ({projectData.files.length} files)
                    </h3>
                    {projectData.files.length > 6 && (
                      <input
                        type="search"
                        value={fileSearch}
                        onChange={(e) => setFileSearch(e.target.value)}
                        placeholder="Filter files…"
                        className="w-48 bg-[#F5F5F7] border border-transparent focus:bg-white focus:border-[#0071E3] focus:ring-4 focus:ring-[#0071E3]/15 rounded-xl px-3 py-1 text-xs text-[#1D1D1F] placeholder:text-[#86868B] focus:outline-none transition-all"
                      />
                    )}
                  </div>

                  {categorizedFiles.length === 0 ? (
                    <p className="text-xs text-[#86868B] py-2">No workspace files match &ldquo;{fileSearch}&rdquo;.</p>
                  ) : (
                    <div className="space-y-2">
                      {categorizedFiles.map((group) => {
                        const isCollapsed = Boolean(collapsedGroups[group.key]);
                        return (
                          <div key={group.key} className="rounded-2xl border border-black/[0.06] bg-[#FAFAFC] overflow-hidden">
                            <button
                              type="button"
                              onClick={() =>
                                setCollapsedGroups((prev) => ({ ...prev, [group.key]: !prev[group.key] }))
                              }
                              className="w-full px-3.5 py-2.5 flex items-center justify-between text-left hover:bg-[#F5F5F7] transition-colors cursor-pointer"
                            >
                              <div className="flex items-center gap-2">
                                <span className="text-[10px] text-[#86868B] w-3">
                                  {isCollapsed ? "▸" : "▾"}
                                </span>
                                <span className="text-xs font-semibold text-[#1D1D1F]">{group.label}</span>
                              </div>
                              <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${group.badgeClass}`}>
                                {group.files.length}
                              </span>
                            </button>
                            {!isCollapsed && (
                              <div className="px-3 pb-3 pt-1 flex flex-wrap gap-1.5 border-t border-black/[0.04] bg-white">
                                {group.files.map((file) => (
                                  <button
                                    key={file.path}
                                    type="button"
                                    onClick={() => handleOpenFile(file.path)}
                                    className="inline-flex items-center space-x-1.5 px-2.5 py-1.5 rounded-xl bg-[#FAFAFC] hover:bg-[#F5F5F7] border border-black/[0.07] hover:border-[#0071E3]/40 text-xs font-mono text-[#1D1D1F] transition-all cursor-pointer group"
                                    title={`Click to view contents of ${file.path}`}
                                  >
                                    <span className="group-hover:text-[#0071E3] transition-colors">{file.path}</span>
                                    <span className="text-[10px] text-[#86868B] font-sans">({(file.size / 1024).toFixed(1)} KB)</span>
                                    {file.costUSD !== undefined && file.costUSD > 0 && (
                                      <span className="px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200/80 text-[10px] font-mono font-medium">
                                        ${file.costUSD.toFixed(5)}
                                      </span>
                                    )}
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Structured Verification & Release Scorecard */}
          {projectData?.verificationReport && (
            <VerificationScorecard
              scorecard={projectData.verificationReport}
              prUrl={sanitizeExternalUrl(projectData.prUrl)}
              onOpenFile={handleOpenFile}
            />
          )}

          {/* Resumable Checkpoint / Budget Pause Recovery Banner */}
          {projectData && (projectData.status === "INTERRUPTED" || projectData.status === "BUDGET_EXCEEDED") && (
            <div className="bg-white border-2 border-amber-300 rounded-3xl p-6 shadow-[0_8px_24px_rgba(245,158,11,0.1)] space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <span className="inline-block px-2.5 py-0.5 rounded-full text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-200/80 mb-1.5">
                    {projectData.status === "BUDGET_EXCEEDED" ? "BUDGET CAP REACHED" : "INTERRUPTED — RESUMABLE"}
                  </span>
                  <h3 className="text-base font-semibold text-[#1D1D1F]">
                    {projectData.status === "BUDGET_EXCEEDED"
                      ? "Pipeline paused to protect your spend budget"
                      : "Pipeline interrupted — checkpoint preserved"}
                  </h3>
                  <p className="text-xs text-[#6E6E73] mt-1">
                    {projectData.checkpoint
                      ? `Last checkpoint saved at phase ${projectData.checkpoint.phase} (${projectData.checkpoint.completedWaves.length} wave(s), ${projectData.checkpoint.completedFiles.length} file(s) cached on disk).`
                      : "Completed workspace files are preserved on disk and will be reused on resume."}
                  </p>
                </div>
              </div>
              {!isViewer && (
                <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-black/[0.06]">
                  {projectData.status === "BUDGET_EXCEEDED" && (
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={resumeBudgetInput}
                      onChange={(e) => setResumeBudgetInput(e.target.value)}
                      placeholder={`New cap USD (was $${projectData.budgetUsd ?? 5})`}
                      className="w-56 bg-[#F5F5F7] border border-[#D2D2D7] rounded-xl px-3 py-2 text-xs font-mono text-[#1D1D1F] focus:outline-none focus:bg-white focus:border-[#0071E3]"
                    />
                  )}
                  <button
                    type="button"
                    disabled={resumingRun}
                    onClick={handleResumeRun}
                    className="px-5 py-2 rounded-full bg-[#0071E3] hover:bg-[#0077ED] text-white text-xs font-medium shadow-xs disabled:opacity-50 cursor-pointer"
                  >
                    {resumingRun ? "Resuming…" : "Resume from Checkpoint"}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Approval Action Card when status is AWAITING_APPROVAL */}
          {projectData?.status === "AWAITING_APPROVAL" && (
            <div className="bg-white border-2 border-[#0071E3]/30 rounded-3xl p-6 sm:p-7 shadow-[0_8px_28px_rgba(0,113,227,0.08)] space-y-5">
              <div className="flex items-start space-x-4">
                <div className="w-11 h-11 rounded-2xl bg-[#0071E3]/[0.1] border border-[#0071E3]/20 flex items-center justify-center text-lg text-[#0071E3] font-semibold shrink-0">
                  ✓
                </div>
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-lg font-semibold tracking-[-0.015em] text-[#1D1D1F]">Planning Specifications Ready for Review</h3>
                    <span className="px-2.5 py-0.5 rounded-full text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-200/80">
                      AWAITING APPROVAL
                    </span>
                  </div>
                  <p className="text-xs text-[#6E6E73] leading-relaxed">
                    Planning specifications (<code className="text-[#0071E3] font-mono">docs/prd.md</code>, <code className="text-[#0071E3] font-mono">docs/architecture.md</code>, <code className="text-[#0071E3] font-mono">data/database.md</code>, <code className="text-[#0071E3] font-mono">docs/ui_ux.md</code>) are ready. Review the files and execution DAG below, then approve to launch contract-first code synthesis.
                  </p>
                </div>
              </div>

              {projectData.contract && projectData.contract.waves.length > 0 && (
                <div className="space-y-2.5 pt-2 border-t border-black/[0.06]">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-medium text-[#86868B] uppercase tracking-wider">
                      Planned DAG Synthesis Waves ({projectData.contract.waves.length} waves)
                    </h4>
                    {projectData.contract.moduleName && (
                      <span className="text-[11px] font-mono text-[#6E6E73]">
                        module: {projectData.contract.moduleName}
                      </span>
                    )}
                  </div>
                  {renderDagWaves(projectData.contract.waves)}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-4 pt-3 border-t border-black/[0.06]">
                <button
                  onClick={handleApprove}
                  disabled={isViewer || approving}
                  className="px-6 py-2.5 rounded-full bg-[#0071E3] hover:bg-[#0077ED] active:scale-[0.98] text-white font-medium text-xs transition-all shadow-sm flex items-center space-x-2 cursor-pointer disabled:opacity-50"
                >
                  {approving ? (
                    <>
                      <div className="w-3.5 h-3.5 border-2 border-white/40 border-t-white rounded-full animate-spin" />
                      <span>Starting Implementation...</span>
                    </>
                  ) : (
                    <span>Approve &amp; Begin Code Implementation</span>
                  )}
                </button>
                <span className="text-[11px] text-[#86868B]">
                  Tip: Click any spec file above and choose <strong>Edit</strong> to tweak directly, or request AI revisions below.
                </span>
              </div>

              {!isViewer && (
                <form onSubmit={handleReviseSpecs} className="pt-3 border-t border-black/[0.06] flex flex-col sm:flex-row gap-2.5">
                  <input
                    type="text"
                    value={specFeedback}
                    onChange={(e) => setSpecFeedback(e.target.value)}
                    placeholder="Request spec revisions before approving (e.g. add Redis caching & rate-limiting to API spec)…"
                    className="flex-1 bg-[#F5F5F7] border border-transparent focus:bg-white focus:border-[#0071E3] focus:ring-4 focus:ring-[#0071E3]/15 rounded-xl px-3.5 py-2 text-xs text-[#1D1D1F] placeholder:text-[#86868B] focus:outline-none transition-all"
                  />
                  <button
                    type="submit"
                    disabled={revisingSpecs || !specFeedback.trim()}
                    className="px-4 py-2 rounded-xl bg-[#F5F5F7] hover:bg-[#E8E8ED] border border-black/[0.06] text-[#1D1D1F] text-xs font-semibold shrink-0 disabled:opacity-50 cursor-pointer"
                  >
                    {revisingSpecs ? "Revising…" : "Revise Specs"}
                  </button>
                </form>
              )}
            </div>
          )}

          {/* Interactive Follow-Up Iteration Prompt Bar (Surgical Feature / Bug-Fix Loop) */}
          {projectData && !isViewer && ["ACTIVE", "COMPLETED", "FAILED", "CANCELLED"].includes(projectData.status) && projectData.files.length > 0 && (
            <form
              onSubmit={handleIterate}
              className="bg-white border border-black/[0.06] rounded-3xl p-5 sm:p-6 shadow-[0_2px_16px_rgba(0,0,0,0.04)] space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold tracking-[-0.02em] text-[#1D1D1F]">
                    Iterate on Workspace
                  </h2>
                  <p className="text-xs text-[#6E6E73]">
                    Request follow-up features, refactors, or fixes — the Iteration Agent applies surgical edits and records unified diffs without regenerating the repo.
                  </p>
                </div>
              </div>
              <div className="flex flex-col sm:flex-row gap-2.5">
                <input
                  type="text"
                  value={iterationPrompt}
                  onChange={(e) => setIterationPrompt(e.target.value)}
                  placeholder="e.g. Add pagination & CSV export to GET /v1/invoices with unit tests…"
                  className="flex-1 bg-[#F5F5F7] border border-transparent focus:bg-white focus:border-[#0071E3] focus:ring-4 focus:ring-[#0071E3]/15 rounded-xl px-4 py-2.5 text-xs text-[#1D1D1F] placeholder:text-[#86868B] focus:outline-none transition-all"
                />
                <button
                  type="submit"
                  disabled={iterating || !iterationPrompt.trim()}
                  className="px-5 py-2.5 rounded-xl bg-[#0071E3] hover:bg-[#0077ED] text-white text-xs font-medium shadow-xs disabled:opacity-50 shrink-0 cursor-pointer"
                >
                  {iterating ? "Applying…" : "Apply Iteration"}
                </button>
              </div>
              {safeRepoUrl && (
                <label className="inline-flex items-center gap-2 text-xs text-[#6E6E73] select-none cursor-pointer">
                  <input
                    type="checkbox"
                    checked={iterationPushPr}
                    onChange={(e) => setIterationPushPr(e.target.checked)}
                    className="rounded border-[#D2D2D7] accent-[#0071E3]"
                  />
                  <span>Automatically push branch &amp; open/update GitHub Pull Request after iteration</span>
                </label>
              )}
            </form>
          )}

          {/* Collapsible Architecture DAG Wave Preview (post-approval / completed runs) */}
          {projectData && projectData.status !== "AWAITING_APPROVAL" && projectData.contract && projectData.contract.waves.length > 0 && (
            <div className="bg-white border border-black/[0.06] rounded-3xl p-5 sm:p-6 shadow-[0_2px_16px_rgba(0,0,0,0.04)] space-y-4">
              <button
                type="button"
                onClick={() => setDagExpanded((prev) => !prev)}
                className="w-full flex items-center justify-between text-left cursor-pointer"
              >
                <div>
                  <h2 className="text-base font-semibold tracking-[-0.02em] text-[#1D1D1F]">
                    Architecture Execution DAG
                  </h2>
                  <p className="text-xs text-[#6E6E73] mt-0.5">
                    {projectData.contract.waves.length} topological waves •{" "}
                    {projectData.contract.waves.reduce((sum, w) => sum + w.length, 0)} contracted modules
                  </p>
                </div>
                <span className="px-3 py-1 rounded-full bg-[#F5F5F7] text-xs font-medium text-[#1D1D1F]">
                  {dagExpanded ? "Hide Waves" : "Inspect Waves"}
                </span>
              </button>
              {dagExpanded && renderDagWaves(projectData.contract.waves)}
            </div>
          )}

          {/* Live Agent Debates & Output */}
          <div className="bg-white border border-black/[0.06] rounded-3xl p-6 sm:p-7 shadow-[0_2px_16px_rgba(0,0,0,0.04)] flex flex-col min-h-[500px]">
            <div className="flex flex-wrap justify-between items-center mb-5 gap-3">
              <div>
                <h2 className="text-lg font-semibold tracking-[-0.02em] text-[#1D1D1F]">Live Agent Output</h2>
                <p className="text-xs text-[#6E6E73]">Real-time stream from the Valkyrie multi-agent pipeline</p>
              </div>
              <div className="flex items-center space-x-2">
                <button
                  onClick={scrollToBottom}
                  className={`px-3 py-1.5 rounded-full border text-xs font-medium transition-all cursor-pointer ${
                    autoScroll 
                      ? "bg-[#F5F5F7] border-black/[0.06] text-[#6E6E73] hover:text-[#1D1D1F]"
                      : "bg-amber-50 border-amber-200 text-amber-800 hover:bg-amber-100 font-semibold"
                  }`}
                  title={autoScroll ? "Auto-scroll enabled (scroll up to pause)" : "Auto-scroll paused (click to resume)"}
                >
                  {autoScroll ? "Auto-scroll On" : "Resume Auto-scroll"}
                </button>
                <button
                  onClick={handleCopyLogs}
                  className="px-3 py-1.5 rounded-full bg-[#F5F5F7] hover:bg-[#E8E8ED] border border-black/[0.06] text-[#1D1D1F] text-xs font-medium transition-all cursor-pointer"
                  title="Copy all live logs to clipboard"
                >
                  {copied ? (
                    <span className="text-emerald-700 font-semibold">✓ Copied</span>
                  ) : (
                    <span>Copy Logs</span>
                  )}
                </button>
              </div>
            </div>

            {isViewer && (
              <div className="mb-4 p-3 rounded-2xl bg-amber-50 border border-amber-200/80 text-xs text-amber-800 font-sans">
                Swarm operations (Restart, Cancel, Approve) are disabled for Viewers.
              </div>
            )}

            {/* Log Filter Pills & Search */}
            <div className="flex flex-wrap items-center justify-between gap-2.5 mb-3.5">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { key: "all", label: "All" },
                    { key: "errors", label: "Errors & Warnings" },
                    { key: "tools", label: "Tools" },
                    { key: "developer", label: "Developer" },
                    { key: "security", label: "Security" },
                    { key: "qa", label: "QA" }
                  ] as const
                ).map((pill) => (
                  <button
                    key={pill.key}
                    type="button"
                    onClick={() => setLogFilter(pill.key)}
                    className={`px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
                      logFilter === pill.key
                        ? "bg-[#1D1D1F] text-white"
                        : "bg-[#F5F5F7] text-[#6E6E73] hover:bg-[#E8E8ED] hover:text-[#1D1D1F]"
                    }`}
                  >
                    {pill.label}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="search"
                  value={logSearch}
                  onChange={(e) => setLogSearch(e.target.value)}
                  placeholder="Search logs…"
                  className="w-44 bg-[#F5F5F7] border border-transparent focus:bg-white focus:border-[#0071E3] focus:ring-4 focus:ring-[#0071E3]/15 rounded-xl px-3 py-1 text-xs text-[#1D1D1F] placeholder:text-[#86868B] focus:outline-none transition-all"
                />
                <span className="text-[11px] font-mono text-[#86868B]">
                  {filteredLogs.length}/{logs.length}
                </span>
              </div>
            </div>

            <div 
              ref={logsContainerRef}
              onScroll={handleLogsScroll}
              className="flex-1 bg-[#FAFAFC] rounded-2xl border border-black/[0.06] p-5 font-mono text-xs overflow-y-scroll custom-scrollbar space-y-4 max-h-[520px]"
            >
              {filteredLogs.length === 0 ? (
                <div className="py-12 text-center font-sans">
                  <p className="text-sm font-medium text-[#1D1D1F]">No log entries match your filter</p>
                  <button
                    type="button"
                    onClick={() => {
                      setLogFilter("all");
                      setLogSearch("");
                    }}
                    className="mt-2 text-xs font-medium text-[#0071E3] hover:underline cursor-pointer"
                  >
                    Clear log filters
                  </button>
                </div>
              ) : (
                filteredLogs.map((log, index) => (
                  <div key={index} className="space-y-1">
                    <div className="flex items-center space-x-2 text-[10px]">
                      <span className="text-[#86868B]">{log.timestamp}</span>
                      <span className={`font-semibold px-2 py-0.5 rounded-full border ${
                        log.agent === "Developer Agent" 
                          ? "bg-blue-50 text-[#0071E3] border-blue-200/80" 
                          : log.agent === "Security Architect"
                          ? "bg-purple-50 text-purple-700 border-purple-200/80"
                          : log.agent === "QA Engineer (Local Runner)" || log.agent === "QA Engineer (Runner)"
                          ? "bg-amber-50 text-amber-800 border-amber-200/80"
                          : "bg-white text-[#424245] border-black/[0.08]"
                      }`}>
                        {log.agent}
                      </span>
                    </div>
                    <p className={`leading-relaxed whitespace-pre-wrap ${
                      log.type === "success" 
                        ? "text-emerald-700" 
                        : log.type === "error" 
                        ? "text-red-600 font-medium"
                        : log.type === "warning"
                        ? "text-amber-700"
                        : "text-[#1D1D1F]"
                    }`}>
                      {log.message}
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>
        </section>

      </main>

      {/* Interactive File Viewer Modal (Apple Light Sheet) */}
      {(activeFile || loadingFile) && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/25 backdrop-blur-md animate-fade-in"
          onClick={(e) => {
            if (e.target === e.currentTarget) setActiveFile(null);
          }}
        >
          <div className="bg-white border border-black/[0.1] rounded-3xl w-full max-w-4xl max-h-[85vh] flex flex-col shadow-[0_24px_64px_rgba(0,0,0,0.18)] overflow-hidden">
            {/* Modal Header */}
            <div className="px-6 py-4 border-b border-black/[0.06] flex flex-wrap justify-between items-center gap-3 bg-[#FAFAFC]">
              <div>
                <h3 className="text-sm font-semibold font-mono text-[#1D1D1F]">{activeFile?.path || "Loading file..."}</h3>
                {activeFile && (
                  <div className="flex items-center space-x-2 text-[11px] text-[#86868B] font-sans mt-0.5">
                    <span>{(activeFile.size / 1024).toFixed(2)} KB</span>
                    <span>•</span>
                    <span>{activeFile.content.split("\n").length} lines</span>
                    {activeFile.costUSD !== undefined && activeFile.costUSD > 0 && (
                      <>
                        <span>•</span>
                        <span className="text-emerald-700 font-medium font-mono">
                          ${activeFile.costUSD.toFixed(5)} ({activeFile.tokens?.toLocaleString()} tokens)
                        </span>
                      </>
                    )}
                  </div>
                )}
              </div>

              <div className="flex items-center space-x-2.5">
                {/* Apple Segmented Control: Rendered vs Raw vs Edit vs Diffs */}
                {activeFile && (
                  <div className="flex items-center bg-[#EBEBF0] rounded-xl p-0.5">
                    <button
                      type="button"
                      onClick={() => setViewMode("rendered")}
                      className={`px-3 py-1 rounded-[10px] text-xs font-medium transition-all cursor-pointer ${
                        viewMode === "rendered"
                          ? "bg-white text-[#1D1D1F] shadow-xs"
                          : "text-[#6E6E73] hover:text-[#1D1D1F]"
                      }`}
                    >
                      Rendered
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewMode("raw")}
                      className={`px-3 py-1 rounded-[10px] text-xs font-medium transition-all cursor-pointer ${
                        viewMode === "raw"
                          ? "bg-white text-[#1D1D1F] shadow-xs"
                          : "text-[#6E6E73] hover:text-[#1D1D1F]"
                      }`}
                    >
                      Raw Code
                    </button>
                    {!isViewer && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditedContent(activeFile.content);
                          setViewMode("edit");
                        }}
                        className={`px-3 py-1 rounded-[10px] text-xs font-medium transition-all cursor-pointer ${
                          viewMode === "edit"
                            ? "bg-white text-[#1D1D1F] shadow-xs"
                            : "text-[#6E6E73] hover:text-[#1D1D1F]"
                        }`}
                      >
                        Edit
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setViewMode("diffs")}
                      className={`px-3 py-1 rounded-[10px] text-xs font-medium transition-all cursor-pointer ${
                        viewMode === "diffs"
                          ? "bg-white text-[#1D1D1F] shadow-xs"
                          : "text-[#6E6E73] hover:text-[#1D1D1F]"
                      }`}
                    >
                      Diffs{fileDiffs.length > 0 ? ` (${fileDiffs.length})` : ""}
                    </button>
                  </div>
                )}

                {activeFile && viewMode === "edit" && !isViewer && (
                  <button
                    type="button"
                    disabled={savingFile}
                    onClick={handleSaveFileEdit}
                    className="px-3.5 py-1.5 rounded-full bg-[#0071E3] hover:bg-[#0077ED] text-white text-xs font-medium transition-all disabled:opacity-50 cursor-pointer"
                  >
                    {savingFile ? "Saving…" : "Save Changes"}
                  </button>
                )}

                {activeFile && (
                  <button
                    onClick={() => {
                      navigator.clipboard.writeText(activeFile.content);
                      setCopiedFile(true);
                      setTimeout(() => setCopiedFile(false), 2000);
                    }}
                    className="px-3 py-1.5 rounded-full bg-[#F5F5F7] hover:bg-[#E8E8ED] border border-black/[0.06] text-[#1D1D1F] text-xs font-medium transition-all cursor-pointer"
                  >
                    {copiedFile ? (
                      <span className="text-emerald-700 font-semibold">✓ Copied</span>
                    ) : (
                      <span>Copy</span>
                    )}
                  </button>
                )}
                <button
                  onClick={() => setActiveFile(null)}
                  className="w-8 h-8 rounded-full bg-[#F5F5F7] hover:bg-[#E8E8ED] text-[#6E6E73] hover:text-[#1D1D1F] transition-all flex items-center justify-center font-semibold text-xs cursor-pointer"
                  aria-label="Close file viewer"
                >
                  ✕
                </button>
              </div>
            </div>

            {/* Modal Body */}
            <div className="p-6 overflow-y-auto bg-white custom-scrollbar flex-1">
              {loadingFile ? (
                <div className="py-16 text-center space-y-3">
                  <div className="w-8 h-8 border-2 border-[#E5E5EA] border-t-[#0071E3] rounded-full animate-spin mx-auto" />
                  <p className="text-xs text-[#6E6E73]">Loading file content...</p>
                </div>
              ) : activeFile ? (
                viewMode === "rendered" ? (
                  <SimpleMarkdownView content={activeFile.content} />
                ) : viewMode === "edit" ? (
                  <textarea
                    value={editedContent}
                    onChange={(e) => setEditedContent(e.target.value)}
                    rows={24}
                    className="w-full h-[60vh] font-mono text-xs text-[#1D1D1F] bg-[#FAFAFC] border border-[#D2D2D7] focus:bg-white focus:border-[#0071E3] focus:ring-4 focus:ring-[#0071E3]/15 rounded-2xl p-4 leading-relaxed focus:outline-none resize-none"
                  />
                ) : viewMode === "diffs" ? (
                  loadingDiffs ? (
                    <div className="py-12 text-center text-xs text-[#6E6E73]">Loading diff history…</div>
                  ) : (
                    <DiffViewer diffs={fileDiffs} />
                  )
                ) : (
                  <pre className="whitespace-pre-wrap leading-relaxed select-text font-mono text-xs text-[#1D1D1F] bg-[#FAFAFC] p-4 rounded-2xl border border-black/[0.06]">
                    <code>{activeFile.content}</code>
                  </pre>
                )
              ) : null}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
