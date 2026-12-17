"use client";

import React, { useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { ORCHESTRATOR_URL } from "@/lib/config";
import { getUserSession, type UserSession } from "@/lib/auth";
import { useToast, ToastStack, ConfirmDialog } from "@/components/AppleFeedback";
import { STARTER_BLUEPRINTS, type StarterBlueprint } from "@/lib/blueprints";

interface Project {
  id: string;
  name: string;
  description: string;
  language: string;
  cloud: string;
  status: string;
  createdAt: string;
}

interface Company {
  id: string;
  name: string;
}

interface AttachedFile {
  id: string;
  name: string;
  type: "TXT" | "PDF";
  size: number;
  text: string;
  loading: boolean;
  error?: string;
}

export default function Dashboard() {
  const router = useRouter();
  const [projects, setProjects] = useState<Project[]>([]);
  const [user, setUser] = useState<UserSession | null>(null);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [selectedCompanyId, setSelectedCompanyId] = useState("");

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [attachedFiles, setAttachedFiles] = useState<AttachedFile[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [workspaceMode, setWorkspaceMode] = useState<"greenfield" | "import">("greenfield");
  const [importRepoUrl, setImportRepoUrl] = useState("");
  const [budgetUsd, setBudgetUsd] = useState("5.00");
  const [creatingRun, setCreatingRun] = useState(false);

  const [language, setLanguage] = useState("go");
  const [cloud, setCloud] = useState("aws");
  const [dbPlatform, setDbPlatform] = useState("postgresql");
  const [projectScope, setProjectScope] = useState<"small" | "medium" | "large">("medium");
  const [vcsRepo, setVcsRepo] = useState("");
  const [vcsAuthType, setVcsAuthType] = useState("personal_access_token");
  const [githubInstallationId, setGithubInstallationId] = useState("");

  // Active Pipelines search & status filters + Apple feedback dialogs
  const [projectSearch, setProjectSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"ALL" | "ACTIVE" | "APPROVAL" | "RUNNING" | "FAILED">("ALL");
  const [pendingDeleteProject, setPendingDeleteProject] = useState<Project | null>(null);
  const [deletingProject, setDeletingProject] = useState(false);
  const { toasts, toast, dismiss } = useToast();

  const fetchProjects = async (token: string) => {
    try {
      const response = await fetch(`${ORCHESTRATOR_URL}/api/projects`, {
        headers: {
          "Authorization": `Bearer ${token}`
        }
      });
      if (response.ok) {
        const data = await response.json();
        setProjects(data.map((p: any) => ({
          id: p.id,
          name: p.name,
          description: p.description || "",
          language: p.programmingLanguage || "TypeScript",
          cloud: p.deployTarget || "AWS",
          status: p.agentRuns?.[0]?.status || "PLANNING",
          createdAt: p.createdAt.split("T")[0]
        })));
      } else if (response.status === 401) {
        localStorage.removeItem("token");
        router.push("/login");
      }
    } catch (err) {
      console.error("Error fetching projects:", err);
    }
  };

  const fetchCompanies = async (token: string) => {
    try {
      const response = await fetch(`${ORCHESTRATOR_URL}/api/admin/companies`, {
        headers: {
          "Authorization": `Bearer ${token}`
        }
      });
      if (response.ok) {
        const data = await response.json();
        setCompanies(data);
        if (data.length > 0) {
          setSelectedCompanyId(data[0].id);
        }
      }
    } catch (err) {
      console.error("Error fetching companies:", err);
    }
  };

  useEffect(() => {
    const session = getUserSession();
    if (!session) {
      router.push("/login");
      return;
    }
    setUser(session);
    const token = localStorage.getItem("token");
    if (token) {
      fetchProjects(token);
      if (session.role === "admin") {
        fetchCompanies(token);
      }
    }
  }, [router]);

  const handleLogout = () => {
    void fetch(`${ORCHESTRATOR_URL}/api/auth/logout`, { method: "POST", credentials: "include" }).catch(() => {});
    localStorage.removeItem("token");
    router.push("/login");
  };

  const applyBlueprint = (bp: StarterBlueprint) => {
    setWorkspaceMode("greenfield");
    setName(bp.projectName);
    setLanguage(bp.language);
    setCloud(bp.cloud);
    setDbPlatform(bp.dbPlatform);
    setProjectScope(bp.projectScope);
    setDescription(bp.description);
    toast(`Loaded "${bp.title}" starter blueprint.`, "info");
  };

  const handleDeleteClick = (project: Project, e: React.MouseEvent) => {
    e.stopPropagation();
    if (user?.role === "viewer") {
      toast("Permission Denied: Viewers cannot delete projects.", "error");
      return;
    }
    setPendingDeleteProject(project);
  };

  const confirmDeleteProject = async () => {
    if (!pendingDeleteProject) return;
    const token = localStorage.getItem("token");
    setDeletingProject(true);
    try {
      const response = await fetch(`${ORCHESTRATOR_URL}/api/projects/${pendingDeleteProject.id}`, {
        method: "DELETE",
        headers: {
          "Authorization": `Bearer ${token}`
        }
      });
      if (response.ok) {
        toast(`Deleted "${pendingDeleteProject.name}" and cleaned up workspace.`, "success");
        setPendingDeleteProject(null);
        if (token) fetchProjects(token);
      } else {
        const errData = await response.json();
        toast(errData.error || "Failed to delete project.", "error");
      }
    } catch (err) {
      console.error("Error deleting project:", err);
      toast("Network error while deleting project.", "error");
    } finally {
      setDeletingProject(false);
    }
  };

  const MAX_UPLOAD_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB

  const handleFileUpload = async (files: FileList | File[]) => {
    const fileArray = Array.from(files);
    
    for (const file of fileArray) {
      if (file.size > MAX_UPLOAD_SIZE_BYTES) {
        toast(`File '${file.name}' exceeds the 10 MB upload limit.`, "warning");
        continue;
      }
      const fileId = `file-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
      const isPdf = file.name.toLowerCase().endsWith(".pdf") || file.type === "application/pdf";
      const isTxt = file.name.toLowerCase().endsWith(".txt") || file.type === "text/plain";

      if (!isPdf && !isTxt) {
        toast(`Unsupported file format for '${file.name}'. Please upload .txt or .pdf specification files.`, "warning");
        continue;
      }

      const newFile: AttachedFile = {
        id: fileId,
        name: file.name,
        type: isPdf ? "PDF" : "TXT",
        size: file.size,
        text: "",
        loading: true
      };

      setAttachedFiles(prev => [...prev, newFile]);

      try {
        if (isTxt) {
          const text = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = (e) => resolve((e.target?.result as string) || "");
            reader.onerror = (e) => reject(e);
            reader.readAsText(file);
          });
          setAttachedFiles(prev => prev.map(f => f.id === fileId ? { ...f, text, loading: false } : f));
        } else if (isPdf) {
          const formData = new FormData();
          formData.append("file", file);
          const res = await fetch("/api/parse-pdf", {
            method: "POST",
            body: formData
          });
          if (res.ok) {
            const data = await res.json();
            setAttachedFiles(prev => prev.map(f => f.id === fileId ? { ...f, text: data.text, loading: false } : f));
          } else {
            const errData = await res.json();
            setAttachedFiles(prev => prev.map(f => f.id === fileId ? { ...f, loading: false, error: errData.error || "Failed to parse PDF" } : f));
          }
        }
      } catch (err: any) {
        setAttachedFiles(prev => prev.map(f => f.id === fileId ? { ...f, loading: false, error: err.message || "Failed to read file" } : f));
      }
    }
  };

  const removeAttachedFile = (id: string) => {
    setAttachedFiles(prev => prev.filter(f => f.id !== id));
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (user?.role === "viewer") {
      toast("Permission Denied: Viewers cannot trigger new swarm generations.", "error");
      return;
    }
    if (!name) return;
    if (workspaceMode === "import" && !importRepoUrl.trim()) {
      toast("Please enter an HTTPS Git repository URL to import.", "warning");
      return;
    }
    const projectId = `proj-${Date.now()}`;
    const token = localStorage.getItem("token");
    setCreatingRun(true);

    // Append text extracted from uploaded specification documents
    let combinedDescription = description.trim();
    const loadedFilesText = attachedFiles
      .filter(f => !f.loading && f.text && !f.error)
      .map(f => `\n\n--- ATTACHED SPECIFICATION DOCUMENT: ${f.name} (${f.type}) ---\n${f.text}`)
      .join("");

    if (loadedFilesText) {
      combinedDescription = (combinedDescription ? combinedDescription : "Project built according to attached specification documents.") + loadedFilesText;
    }

    try {
      const response = await fetch(`${ORCHESTRATOR_URL}/api/projects/run`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`
        },
        body: JSON.stringify({
          projectId,
          projectName: name,
          language,
          cloud: cloud.toUpperCase(),
          dbPlatform,
          projectScope,
          budgetUsd: budgetUsd ? Number(budgetUsd) : undefined,
          importRepoUrl: workspaceMode === "import" ? importRepoUrl.trim() : undefined,
          description: combinedDescription,
          vcsRepo: vcsRepo || (workspaceMode === "import" ? importRepoUrl.trim() : ""),
          vcsAuthType,
          githubInstallationId: vcsAuthType === "github_app" ? githubInstallationId : undefined,
          tenantId: user?.role === "admin" ? selectedCompanyId : undefined
        }),
      });

      if (response.ok) {
        router.push(`/project/${projectId}/run`);
      } else {
        const errData = await response.json();
        toast(errData.error || "Failed to start agent swarm run.", "error");
      }
    } catch (err) {
      console.error("Error communicating with orchestrator:", err);
      toast("Unable to reach the orchestrator service.", "error");
    } finally {
      setCreatingRun(false);
    }
  };

  const isViewer = user?.role === "viewer";
  const isAdmin = user?.role === "admin";

  const filteredProjects = projects.filter((proj) => {
    const query = projectSearch.trim().toLowerCase();
    const matchesSearch =
      !query ||
      proj.name.toLowerCase().includes(query) ||
      proj.language.toLowerCase().includes(query) ||
      proj.cloud.toLowerCase().includes(query) ||
      proj.description.toLowerCase().includes(query);
    if (!matchesSearch) return false;
    if (statusFilter === "ALL") return true;
    if (statusFilter === "ACTIVE") return proj.status === "ACTIVE";
    if (statusFilter === "APPROVAL") return proj.status === "AWAITING_APPROVAL";
    if (statusFilter === "FAILED") return proj.status === "FAILED" || proj.status === "CANCELLED";
    // RUNNING
    return !["ACTIVE", "AWAITING_APPROVAL", "FAILED", "CANCELLED"].includes(proj.status);
  });

  const inputClass = "w-full bg-white border border-[#D2D2D7] rounded-xl px-3.5 py-2.5 text-sm text-[#1D1D1F] placeholder:text-[#86868B] focus:outline-none focus:border-[#0071E3] focus:ring-4 focus:ring-[#0071E3]/15 transition-all disabled:opacity-50 disabled:bg-[#F5F5F7]";
  const labelClass = "block text-xs font-medium text-[#6E6E73] mb-1.5";

  return (
    <div className="min-h-screen bg-[#F5F5F7] text-[#1D1D1F] font-sans">
      <ToastStack toasts={toasts} onDismiss={dismiss} />
      <ConfirmDialog
        open={Boolean(pendingDeleteProject)}
        title="Delete Project Workspace?"
        description={
          pendingDeleteProject
            ? `This will permanently delete "${pendingDeleteProject.name}" along with its run history and generated code workspace.`
            : ""
        }
        confirmLabel="Delete Project"
        destructive
        busy={deletingProject}
        onConfirm={confirmDeleteProject}
        onCancel={() => setPendingDeleteProject(null)}
      />
      {/* Frosted Apple Navigation Header */}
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
          <nav className="flex flex-wrap items-center justify-start sm:justify-end gap-3 sm:gap-6 text-sm font-medium text-[#6E6E73] w-full sm:w-auto">
            <a href="/dashboard" className="text-[#0071E3] font-semibold transition-colors">Dashboard</a>
            {isAdmin && (
              <a href="/admin" className="hover:text-[#1D1D1F] transition-colors">Administration</a>
            )}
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

      {/* Main Grid */}
      <main className="max-w-7xl mx-auto px-6 py-10 grid grid-cols-1 lg:grid-cols-3 gap-8">
        
        {/* Creator Form */}
        <section className="lg:col-span-2 bg-white border border-black/[0.06] rounded-3xl p-7 sm:p-8 shadow-[0_2px_16px_rgba(0,0,0,0.04)]">
          <div className="flex flex-wrap items-start justify-between gap-4 mb-6">
            <div>
              <h2 className="text-2xl font-semibold tracking-[-0.025em] text-[#1D1D1F] mb-1">
                {workspaceMode === "greenfield" ? "Create New Application" : "Import Existing Repository"}
              </h2>
              <p className="text-[#6E6E73] text-sm">
                {workspaceMode === "greenfield"
                  ? "Describe the system you need or start from a curated blueprint."
                  : "Clone an existing HTTPS Git repository, index its public signatures, and run surgical agent iterations."}
              </p>
            </div>
            <div className="inline-flex bg-[#F5F5F7] p-1 rounded-2xl border border-black/[0.05] shrink-0">
              <button
                type="button"
                onClick={() => setWorkspaceMode("greenfield")}
                className={`px-3.5 py-1.5 rounded-xl text-xs font-medium transition-all cursor-pointer ${
                  workspaceMode === "greenfield"
                    ? "bg-white text-[#1D1D1F] shadow-xs"
                    : "text-[#6E6E73] hover:text-[#1D1D1F]"
                }`}
              >
                New App
              </button>
              <button
                type="button"
                onClick={() => setWorkspaceMode("import")}
                className={`px-3.5 py-1.5 rounded-xl text-xs font-medium transition-all cursor-pointer ${
                  workspaceMode === "import"
                    ? "bg-white text-[#1D1D1F] shadow-xs"
                    : "text-[#6E6E73] hover:text-[#1D1D1F]"
                }`}
              >
                Import Repo
              </button>
            </div>
          </div>

          {/* Starter Blueprint Templates */}
          {workspaceMode === "greenfield" && !isViewer && (
            <div className="mb-6 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[#86868B] uppercase tracking-wider">Starter Blueprints</span>
                <span className="text-[11px] text-[#86868B]">One-click prefill</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                {STARTER_BLUEPRINTS.map((bp) => (
                  <button
                    key={bp.id}
                    type="button"
                    onClick={() => applyBlueprint(bp)}
                    className="text-left p-3 rounded-2xl bg-[#FAFAFC] hover:bg-white border border-black/[0.06] hover:border-[#0071E3]/40 transition-all cursor-pointer group"
                  >
                    <div className="text-xs font-semibold text-[#1D1D1F] group-hover:text-[#0071E3] transition-colors">
                      {bp.title}
                    </div>
                    <p className="text-[11px] text-[#6E6E73] mt-0.5 leading-snug">{bp.subtitle}</p>
                  </button>
                ))}
              </div>
            </div>
          )}

          {isViewer && (
            <div className="mb-6 p-4 rounded-2xl bg-amber-50 border border-amber-200/80 text-xs text-amber-800">
              You are signed in with the <strong>Viewer</strong> role. Workspace creation and pipeline controls are read-only.
            </div>
          )}

          <form onSubmit={handleCreate} className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <div>
                <label className={labelClass}>Project Name</label>
                <input
                  type="text"
                  placeholder="e.g. Billing Microservice"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className={inputClass}
                  required
                  disabled={isViewer}
                />
              </div>

              {isAdmin && companies.length > 0 && (
                <div>
                  <label className={labelClass}>Target Company / Tenant</label>
                  <select
                    value={selectedCompanyId}
                    onChange={(e) => setSelectedCompanyId(e.target.value)}
                    className={inputClass}
                  >
                    {companies.map(c => (
                      <option key={c.id} value={c.id}>{c.name} ({c.id})</option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            {workspaceMode === "import" && (
              <div>
                <label className={labelClass}>Source Git Repository URL (HTTPS)</label>
                <input
                  type="url"
                  placeholder="https://github.com/your-org/existing-service"
                  value={importRepoUrl}
                  onChange={(e) => setImportRepoUrl(e.target.value)}
                  className={`${inputClass} font-mono`}
                  required={workspaceMode === "import"}
                  disabled={isViewer}
                />
                <p className="text-[11px] text-[#86868B] mt-1.5">
                  Valkyrie will shallow-clone this repository, index its public signatures, run an initial OWASP scan, and open the workspace for targeted iterations and PR creation.
                </p>
              </div>
            )}

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="block text-xs font-medium text-[#6E6E73]">Detailed Requirements</label>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="text-xs font-medium text-[#0071E3] hover:text-[#0077ED] flex items-center space-x-1 transition-colors disabled:opacity-50 cursor-pointer"
                  disabled={isViewer}
                >
                  <span>Attach .txt / .pdf Documents</span>
                </button>
                <input
                  type="file"
                  ref={fileInputRef}
                  onChange={(e) => e.target.files && handleFileUpload(e.target.files)}
                  multiple
                  accept=".txt,.pdf,text/plain,application/pdf"
                  className="hidden"
                />
              </div>

              <textarea
                placeholder="Specify endpoints, authentication, database structure, failover behavior, caching, and core business flows..."
                rows={4}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className={inputClass}
                disabled={isViewer}
              />

              {/* Drag & Drop File Upload Zone */}
              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  if (!isViewer && e.dataTransfer.files) {
                    handleFileUpload(e.dataTransfer.files);
                  }
                }}
                onClick={() => !isViewer && fileInputRef.current?.click()}
                className="mt-2.5 border border-dashed border-[#D2D2D7] hover:border-[#0071E3] bg-[#FAFAFC] hover:bg-[#0071E3]/[0.02] rounded-2xl p-3.5 text-center transition-colors cursor-pointer group"
              >
                <p className="text-xs text-[#6E6E73] group-hover:text-[#1D1D1F] transition-colors">
                  Drag &amp; drop specification files here or click to browse (<span className="font-mono text-[#1D1D1F]">.txt, .pdf</span>)
                </p>
              </div>

              {/* Attached Files Badge List */}
              {attachedFiles.length > 0 && (
                <div className="mt-3 space-y-2">
                  {attachedFiles.map(file => (
                    <div key={file.id} className="flex items-center justify-between bg-[#F5F5F7] border border-black/[0.06] rounded-xl px-3.5 py-2 text-xs">
                      <div className="flex items-center space-x-2 overflow-hidden">
                        <span className={`px-2 py-0.5 rounded-md text-[10px] font-semibold uppercase ${
                          file.type === "PDF" 
                            ? "bg-red-50 text-red-600 border border-red-200/80"
                            : "bg-blue-50 text-[#0071E3] border border-blue-200/80"
                        }`}>
                          {file.type}
                        </span>
                        <span className="font-medium text-[#1D1D1F] truncate max-w-[200px] sm:max-w-[300px]" title={file.name}>
                          {file.name}
                        </span>
                        <span className="text-[11px] text-[#86868B] font-mono">
                          ({(file.size / 1024).toFixed(1)} KB)
                        </span>
                      </div>

                      <div className="flex items-center space-x-2">
                        {file.loading ? (
                          <span className="text-[11px] text-amber-700 animate-pulse font-medium">Parsing...</span>
                        ) : file.error ? (
                          <span className="text-[11px] text-red-600 font-medium" title={file.error}>Error</span>
                        ) : (
                          <span className="text-[11px] text-emerald-700 font-medium font-mono">
                            ✓ {file.text.length.toLocaleString()} chars
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => removeAttachedFile(file.id)}
                          className="text-[#86868B] hover:text-red-600 font-semibold px-1 transition-colors cursor-pointer"
                          title="Remove file"
                        >
                          ✕
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <div>
                <label className={labelClass}>Programming Language</label>
                <select
                  value={language}
                  onChange={(e) => setLanguage(e.target.value)}
                  className={inputClass}
                  disabled={isViewer}
                >
                  <option value="go">Go (Fiber/Gin)</option>
                  <option value="typescript">TypeScript (Next.js/Node)</option>
                  <option value="python">Python (FastAPI/Django)</option>
                  <option value="java">Java (Spring Boot / Maven)</option>
                  <option value="cpp">C++ (CMake / STL)</option>
                  <option value="csharp">C# (.NET 8 / ASP.NET Core)</option>
                </select>
              </div>

              {/* Source Code Scope Selection */}
              <div className="md:col-span-2">
                <label className={labelClass}>
                  Source Code Scope (Application Code Files Only)
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <button
                    type="button"
                    onClick={() => setProjectScope("small")}
                    disabled={isViewer}
                    className={`p-3.5 rounded-2xl border text-left transition-all cursor-pointer ${
                      projectScope === "small"
                        ? "bg-[#0071E3]/[0.06] border-[#0071E3] ring-2 ring-[#0071E3]/15"
                        : "bg-white border-[#D2D2D7] hover:border-[#86868B]"
                    }`}
                  >
                    <div className={`font-semibold text-xs ${projectScope === "small" ? "text-[#0071E3]" : "text-[#1D1D1F]"}`}>
                      Small Scope
                    </div>
                    <p className="text-[11px] text-[#6E6E73] mt-1 leading-tight">2 – 4 Code Files (Microservices &amp; Utilities)</p>
                  </button>

                  <button
                    type="button"
                    onClick={() => setProjectScope("medium")}
                    disabled={isViewer}
                    className={`p-3.5 rounded-2xl border text-left transition-all cursor-pointer ${
                      projectScope === "medium"
                        ? "bg-[#0071E3]/[0.06] border-[#0071E3] ring-2 ring-[#0071E3]/15"
                        : "bg-white border-[#D2D2D7] hover:border-[#86868B]"
                    }`}
                  >
                    <div className={`font-semibold text-xs ${projectScope === "medium" ? "text-[#0071E3]" : "text-[#1D1D1F]"}`}>
                      Medium Scope
                    </div>
                    <p className="text-[11px] text-[#6E6E73] mt-1 leading-tight">5 – 8 Code Files (Standard Services)</p>
                  </button>

                  <button
                    type="button"
                    onClick={() => setProjectScope("large")}
                    disabled={isViewer}
                    className={`p-3.5 rounded-2xl border text-left transition-all cursor-pointer ${
                      projectScope === "large"
                        ? "bg-[#0071E3]/[0.06] border-[#0071E3] ring-2 ring-[#0071E3]/15"
                        : "bg-white border-[#D2D2D7] hover:border-[#86868B]"
                    }`}
                  >
                    <div className={`font-semibold text-xs ${projectScope === "large" ? "text-[#0071E3]" : "text-[#1D1D1F]"}`}>
                      Large Scope
                    </div>
                    <p className="text-[11px] text-[#6E6E73] mt-1 leading-tight">9 – 15+ Code Files (Enterprise Multi-Layer)</p>
                  </button>
                </div>
              </div>

              <div>
                <label className={labelClass}>Target Platform</label>
                <select
                  value={cloud}
                  onChange={(e) => setCloud(e.target.value)}
                  className={inputClass}
                  disabled={isViewer}
                >
                  <option value="onprem">On-Premises (Docker/K8s)</option>
                  <option value="aws">Amazon Web Services (AWS)</option>
                  <option value="gcp">Google Cloud Platform (GCP)</option>
                </select>
              </div>

              <div>
                <label className={labelClass}>Database Platform</label>
                <select
                  value={dbPlatform}
                  onChange={(e) => setDbPlatform(e.target.value)}
                  className={inputClass}
                  disabled={isViewer}
                >
                  <option value="none">None (Stateless / In-Memory)</option>
                  <option value="postgresql">PostgreSQL (Relational)</option>
                  <option value="mongodb">MongoDB (Document)</option>
                  <option value="redis">Redis (In-Memory Key/Value)</option>
                </select>
              </div>

              <div>
                <label className={labelClass}>Spend Budget Cap (USD)</label>
                <input
                  type="number"
                  min="0"
                  max="10000"
                  step="0.50"
                  value={budgetUsd}
                  onChange={(e) => setBudgetUsd(e.target.value)}
                  placeholder="5.00"
                  className={`${inputClass} font-mono`}
                  disabled={isViewer}
                />
              </div>
            </div>

            {/* VCS configuration section */}
            <div className="border-t border-black/[0.06] pt-6 space-y-4">
              <h3 className="text-sm font-semibold text-[#1D1D1F]">Repository &amp; Auth Configuration</h3>
              
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                <div>
                  <label className={labelClass}>VCS Repo URL</label>
                  <input
                    type="text"
                    placeholder="e.g. https://github.com/acme/my-billing-service"
                    value={vcsRepo}
                    onChange={(e) => setVcsRepo(e.target.value)}
                    className={inputClass}
                    disabled={isViewer}
                  />
                </div>

                <div>
                  <label className={labelClass}>Authentication Method</label>
                  <select
                    value={vcsAuthType}
                    onChange={(e) => setVcsAuthType(e.target.value)}
                    className={inputClass}
                    disabled={isViewer}
                  >
                    <option value="personal_access_token">Personal Access Token (GITHUB_TOKEN Env)</option>
                    <option value="github_app">GitHub App Authorization</option>
                  </select>
                </div>
              </div>

              {vcsAuthType === "github_app" && (
                <div className="animate-fadeIn">
                  <label className={labelClass}>GitHub App Installation ID</label>
                  <input
                    type="text"
                    placeholder="e.g. 51239845"
                    value={githubInstallationId}
                    onChange={(e) => setGithubInstallationId(e.target.value)}
                    className={`${inputClass} font-mono`}
                    required={vcsAuthType === "github_app"}
                    disabled={isViewer}
                  />
                  <p className="text-[11px] text-[#86868B] mt-1.5 leading-relaxed">
                    Enter the GitHub App installation numeric ID. The orchestrator will dynamically request an Installation Access Token (IAT) to sign push requests.
                  </p>
                </div>
              )}
            </div>

            <button
              type="submit"
              className="w-full py-3 bg-[#0071E3] hover:bg-[#0077ED] active:scale-[0.99] text-white font-medium text-sm rounded-xl transition-all shadow-sm disabled:opacity-50 cursor-pointer"
              disabled={isViewer || creatingRun}
            >
              {creatingRun
                ? workspaceMode === "import"
                  ? "Cloning & Indexing Repository..."
                  : "Initializing Agent Swarm..."
                : workspaceMode === "import"
                ? "Clone & Index Existing Repository"
                : "Initialize Agent Swarm Run"}
            </button>
          </form>
        </section>

        {/* Existing Projects Sidebar */}
        <section className="bg-white border border-black/[0.06] rounded-3xl p-6 sm:p-7 shadow-[0_2px_16px_rgba(0,0,0,0.04)] flex flex-col">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-xl font-semibold tracking-[-0.02em] text-[#1D1D1F]">Active Pipelines</h2>
            <span className="text-xs font-medium px-2.5 py-0.5 rounded-full bg-[#F5F5F7] text-[#6E6E73]">
              {filteredProjects.length}{filteredProjects.length !== projects.length ? ` / ${projects.length}` : ""}
            </span>
          </div>

          {projects.length > 0 && (
            <div className="space-y-2.5 mb-4">
              <input
                type="search"
                value={projectSearch}
                onChange={(e) => setProjectSearch(e.target.value)}
                placeholder="Search pipelines by name, language, cloud…"
                className="w-full bg-[#F5F5F7] border border-transparent focus:bg-white focus:border-[#0071E3] focus:ring-4 focus:ring-[#0071E3]/15 rounded-xl px-3.5 py-2 text-xs text-[#1D1D1F] placeholder:text-[#86868B] focus:outline-none transition-all"
              />
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    { key: "ALL", label: "All" },
                    { key: "ACTIVE", label: "Active" },
                    { key: "APPROVAL", label: "Approval" },
                    { key: "RUNNING", label: "Running" },
                    { key: "FAILED", label: "Failed" }
                  ] as const
                ).map((pill) => (
                  <button
                    key={pill.key}
                    type="button"
                    onClick={() => setStatusFilter(pill.key)}
                    className={`px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
                      statusFilter === pill.key
                        ? "bg-[#1D1D1F] text-white"
                        : "bg-[#F5F5F7] text-[#6E6E73] hover:bg-[#E8E8ED] hover:text-[#1D1D1F]"
                    }`}
                  >
                    {pill.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          
          <div className="space-y-3 flex-1">
            {projects.length === 0 ? (
              <div className="h-44 rounded-2xl border border-dashed border-[#D2D2D7] bg-[#FAFAFC] flex flex-col items-center justify-center text-center p-6">
                <p className="text-sm font-medium text-[#1D1D1F]">No pipelines yet</p>
                <p className="text-xs text-[#86868B] mt-1">Create your first application on the left to start an agent run.</p>
              </div>
            ) : filteredProjects.length === 0 ? (
              <div className="h-36 rounded-2xl border border-dashed border-[#D2D2D7] bg-[#FAFAFC] flex flex-col items-center justify-center text-center p-6">
                <p className="text-sm font-medium text-[#1D1D1F]">No matching pipelines</p>
                <button
                  type="button"
                  onClick={() => {
                    setProjectSearch("");
                    setStatusFilter("ALL");
                  }}
                  className="mt-2 text-xs font-medium text-[#0071E3] hover:underline cursor-pointer"
                >
                  Reset filters
                </button>
              </div>
            ) : (
              filteredProjects.map((proj) => (
                <div
                  key={proj.id}
                  className="border border-black/[0.06] hover:border-[#0071E3]/40 bg-[#FAFAFC] hover:bg-white p-4 rounded-2xl transition-all cursor-pointer group hover:shadow-[0_4px_14px_rgba(0,0,0,0.05)]"
                  onClick={() => router.push(`/project/${proj.id}/run`)}
                >
                  <div className="flex items-center justify-between mb-1.5 gap-2">
                    <h3 className="font-semibold text-sm text-[#1D1D1F] group-hover:text-[#0071E3] transition-colors truncate">{proj.name}</h3>
                    <div className="flex items-center space-x-1.5 shrink-0">
                      <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                        proj.status === "ACTIVE" 
                          ? "bg-emerald-50 text-emerald-700 border-emerald-200/80" 
                          : proj.status === "QA_LOOP" || proj.status === "AWAITING_APPROVAL"
                          ? "bg-amber-50 text-amber-700 border-amber-200/80"
                          : proj.status === "FAILED" || proj.status === "CANCELLED"
                          ? "bg-red-50 text-red-600 border-red-200/80"
                          : "bg-blue-50 text-[#0071E3] border-blue-200/80"
                      }`}>
                        {proj.status}
                      </span>
                      {!isViewer && (
                        <button
                          onClick={(e) => handleDeleteClick(proj, e)}
                          className="text-xs text-[#86868B] hover:text-red-600 font-semibold px-1.5 py-0.5 rounded-lg hover:bg-red-50 transition-colors cursor-pointer"
                          title="Delete Project"
                        >
                          ✕
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="text-xs text-[#6E6E73] line-clamp-2 mb-3 leading-relaxed">{proj.description}</p>
                  <div className="flex justify-between items-center text-[11px] text-[#86868B] font-mono">
                    <span>{proj.language} • {proj.cloud}</span>
                    <span>{proj.createdAt}</span>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>

      </main>
    </div>
  );
}
