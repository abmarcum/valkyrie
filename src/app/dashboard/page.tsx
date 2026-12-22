"use client";

import React, { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AppHeader, type HeaderUser } from "@/components/AppHeader";
import { ConfirmDialog, ToastStack, useToast } from "@/components/AppleFeedback";
import { STARTER_BLUEPRINTS, type StarterBlueprint } from "@/lib/blueprints";
import type { EnterpriseArchitectureInput } from "@/lib/personas";

interface ProjectSummary {
  id: string;
  name: string;
  inputMode: string;
  description: string;
  language: string;
  cloud: string;
  dbPlatform: string;
  projectScope: string;
  status: string;
  costUSD: number;
  fileCount: number;
  prUrl: string | null;
  createdAt: string;
}

interface AttachedDoc {
  id: string;
  name: string;
  content: string;
  loading: boolean;
  error?: string;
}

const COMPLIANCE_OPTIONS = ["SOC2", "HIPAA", "PCI-DSS", "ISO27001", "GDPR", "FedRAMP"];

function statusStyle(status: string): string {
  switch (status) {
    case "ACTIVE":
      return "bg-emerald-50 text-emerald-700 border-emerald-200/80";
    case "AWAITING_APPROVAL":
      return "bg-amber-50 text-amber-800 border-amber-200/80";
    case "FAILED":
    case "CANCELLED":
    case "BUDGET_EXCEEDED":
      return "bg-red-50 text-red-600 border-red-200/80";
    default:
      return "bg-blue-50 text-[#0071E3] border-blue-200/80";
  }
}

export default function DashboardPage() {
  const router = useRouter();
  const { toasts, toast, dismiss } = useToast();

  const [user, setUser] = useState<HeaderUser | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loading, setLoading] = useState(true);

  // Studio Form State
  const [inputMode, setInputMode] = useState<"prompt" | "enterprise_architecture" | "import">("prompt");
  const [workspaceTopology, setWorkspaceTopology] = useState<"single_service" | "monorepo">("single_service");
  const [projectName, setProjectName] = useState("");
  const [description, setDescription] = useState("");
  const [language, setLanguage] = useState("typescript");
  const [cloud, setCloud] = useState("vercel");
  const [dbPlatform, setDbPlatform] = useState("postgresql");
  const [projectScope, setProjectScope] = useState<"small" | "medium" | "large">("medium");
  const [autopilot, setAutopilot] = useState(false);
  const [budgetUsd, setBudgetUsd] = useState("5.00");
  const [vcsRepoUrl, setVcsRepoUrl] = useState("");
  const [importRepoUrl, setImportRepoUrl] = useState("");

  // Enterprise Architecture structured fields
  const [eaSystemName, setEaSystemName] = useState("");
  const [eaDomain, setEaDomain] = useState("");
  const [eaStyle, setEaStyle] = useState<NonNullable<EnterpriseArchitectureInput["architectureStyle"]>>("modular_monolith");
  const [eaBoundedContexts, setEaBoundedContexts] = useState("");
  const [eaCompliance, setEaCompliance] = useState<string[]>(["SOC2"]);
  const [eaAuthStrategy, setEaAuthStrategy] = useState("OAuth 2.0 / OIDC JWT + RBAC");
  const [eaSlaTargets, setEaSlaTargets] = useState("99.95% availability, p99 < 150ms");
  const [eaIntegrations, setEaIntegrations] = useState("REST/OpenAPI 3.1 + signed webhooks");
  const [eaDataGovernance, setEaDataGovernance] = useState("Strict tenant isolation, encrypted secrets, audit log");
  const [attachedDocs, setAttachedDocs] = useState<AttachedDoc[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [pendingDelete, setPendingDelete] = useState<ProjectSummary | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadProjects = async () => {
    const res = await fetch("/api/projects");
    if (res.ok) {
      const list = (await res.json()) as ProjectSummary[];
      setProjects(list);
    }
  };

  useEffect(() => {
    (async () => {
      try {
        const meRes = await fetch("/api/auth/me");
        const meData = await meRes.json();
        if (!meData.authenticated || !meData.user) {
          router.replace("/login");
          return;
        }
        setUser(meData.user);
        await loadProjects();
      } finally {
        setLoading(false);
      }
    })();
  }, [router]);

  const applyBlueprint = (bp: StarterBlueprint) => {
    setInputMode(bp.mode);
    setProjectName(bp.projectName);
    setLanguage(bp.language);
    setCloud(bp.cloud);
    setDbPlatform(bp.dbPlatform);
    setProjectScope(bp.projectScope);
    setDescription(bp.description);
    if (bp.architectureInput) {
      setEaSystemName(bp.architectureInput.systemName || "");
      setEaDomain(bp.architectureInput.businessDomain || "");
      setEaStyle(bp.architectureInput.architectureStyle || "modular_monolith");
      setEaBoundedContexts(bp.architectureInput.boundedContexts || "");
      setEaCompliance(bp.architectureInput.complianceFrameworks || []);
      setEaAuthStrategy(bp.architectureInput.authStrategy || "");
      setEaSlaTargets(bp.architectureInput.slaTargets || "");
      setEaIntegrations(bp.architectureInput.integrationPatterns || "");
      setEaDataGovernance(bp.architectureInput.dataGovernance || "");
    }
    toast(`Loaded "${bp.title}" blueprint.`, "info");
  };

  const toggleCompliance = (fw: string) => {
    setEaCompliance((prev) => (prev.includes(fw) ? prev.filter((x) => x !== fw) : [...prev, fw]));
  };

  const handleDocUpload = async (files: FileList | null) => {
    if (!files) return;
    for (const file of Array.from(files)) {
      if (file.size > 4 * 1024 * 1024) {
        toast(`'${file.name}' exceeds the 4 MB Vercel serverless upload limit.`, "warning");
        continue;
      }
      const id = `doc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      setAttachedDocs((prev) => [...prev, { id, name: file.name, content: "", loading: true }]);
      try {
        const formData = new FormData();
        formData.append("file", file);
        const res = await fetch("/api/parse-document", { method: "POST", body: formData });
        const data = await res.json();
        if (res.ok) {
          setAttachedDocs((prev) =>
            prev.map((d) => (d.id === id ? { ...d, content: data.text || "", loading: false } : d))
          );
          toast(`Parsed '${file.name}'.`, "success");
        } else {
          setAttachedDocs((prev) =>
            prev.map((d) =>
              d.id === id ? { ...d, loading: false, error: data.error || "Parse failed" } : d
            )
          );
        }
      } catch {
        setAttachedDocs((prev) =>
          prev.map((d) => (d.id === id ? { ...d, loading: false, error: "Upload failed" } : d))
        );
      }
    }
  };

  const handleLaunch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (user?.role === "viewer") {
      toast("Viewers have read-only access and cannot launch generations.", "error");
      return;
    }
    if (!projectName.trim()) {
      toast("Enter a project name.", "warning");
      return;
    }
    if (attachedDocs.some((d) => d.loading)) {
      toast("Wait for attached documents to finish parsing.", "warning");
      return;
    }

    setSubmitting(true);
    try {
      const readyDocs = attachedDocs
        .filter((d) => !d.error && d.content.trim())
        .map((d) => ({ name: d.name, content: d.content }));

      const architectureInput: EnterpriseArchitectureInput | undefined =
        inputMode === "enterprise_architecture"
          ? {
              systemName: eaSystemName || projectName,
              businessDomain: eaDomain,
              architectureStyle: eaStyle,
              boundedContexts: eaBoundedContexts,
              complianceFrameworks: eaCompliance,
              authStrategy: eaAuthStrategy,
              slaTargets: eaSlaTargets,
              integrationPatterns: eaIntegrations,
              dataGovernance: eaDataGovernance,
              attachedDocs: readyDocs,
            }
          : readyDocs.length > 0
            ? { attachedDocs: readyDocs }
            : undefined;

      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectName: projectName.trim(),
          inputMode,
          workspaceTopology,
          description: description.trim(),
          architectureInput,
          language,
          cloud,
          dbPlatform,
          projectScope,
          autopilot,
          vcsRepoUrl: vcsRepoUrl.trim() || undefined,
          importRepoUrl: importRepoUrl.trim() || undefined,
          budgetUsd: Number(budgetUsd) || 5.0,
        }),
      });
      const data = await res.json();
      if (res.ok && data.projectId) {
        toast("Durable workflow launched!", "success");
        router.push(`/project/${data.projectId}`);
      } else {
        toast(data.error || "Failed to launch project.", "error");
      }
    } catch {
      toast("Network error while launching project.", "error");
    } finally {
      setSubmitting(false);
    }
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/projects/${pendingDelete.id}`, { method: "DELETE" });
      if (res.ok) {
        toast(`Deleted "${pendingDelete.name}".`, "success");
        setPendingDelete(null);
        await loadProjects();
      } else {
        toast("Failed to delete project.", "error");
      }
    } finally {
      setDeleting(false);
    }
  };

  const filteredProjects = projects.filter(
    (p) =>
      !searchQuery.trim() ||
      p.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      p.language.toLowerCase().includes(searchQuery.toLowerCase())
  );

  if (loading) {
    return (
      <div className="min-h-screen bg-[#F5F5F7] flex items-center justify-center text-sm text-[#6E6E73]">
        Loading Valkyrie Studio…
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F5F5F7] text-[#1D1D1F]">
      <AppHeader user={user} activePage="dashboard" />
      <ToastStack toasts={toasts} onDismiss={dismiss} />
      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title={`Delete "${pendingDelete?.name || ""}"?`}
        description="This permanently removes the project, all generated files, diffs, and run telemetry from PostgreSQL."
        confirmLabel="Delete Project"
        destructive
        busy={deleting}
        onConfirm={confirmDelete}
        onCancel={() => setPendingDelete(null)}
      />

      <main className="max-w-7xl mx-auto px-5 sm:px-6 py-8 space-y-8">
        {/* Starter Blueprints Strip */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h1 className="text-2xl sm:text-3xl font-semibold tracking-[-0.03em]">
                Enterprise Application Studio
              </h1>
              <p className="text-sm text-[#6E6E73] mt-0.5">
                Generate production applications from a one-shot prompt or full Enterprise Architecture spec.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            {STARTER_BLUEPRINTS.map((bp) => (
              <button
                key={bp.id}
                type="button"
                onClick={() => applyBlueprint(bp)}
                className="text-left bg-white hover:bg-[#FAFAFC] border border-black/[0.06] hover:border-[#0071E3]/40 rounded-2xl p-4 shadow-[0_2px_10px_rgba(0,0,0,0.03)] transition-all cursor-pointer"
              >
                <span
                  className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase mb-2 ${
                    bp.mode === "enterprise_architecture"
                      ? "bg-purple-50 text-purple-700"
                      : "bg-blue-50 text-[#0071E3]"
                  }`}
                >
                  {bp.mode === "enterprise_architecture" ? "Enterprise EA" : "One-Shot"}
                </span>
                <div className="text-xs font-semibold text-[#1D1D1F]">{bp.title}</div>
                <div className="text-[11px] text-[#6E6E73] mt-0.5 line-clamp-2">{bp.subtitle}</div>
              </button>
            ))}
          </div>
        </section>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Creation Form */}
          <section className="lg:col-span-7 bg-white border border-black/[0.06] rounded-3xl p-6 sm:p-8 shadow-[0_2px_20px_rgba(0,0,0,0.04)] space-y-6">
            {/* Segmented Mode Switcher */}
            <div className="grid grid-cols-3 bg-[#F5F5F7] p-1 rounded-2xl border border-black/[0.05]">
              {[
                { id: "prompt", label: "One-Shot Prompt" },
                { id: "enterprise_architecture", label: "Enterprise Architecture" },
                { id: "import", label: "Import GitHub Repo" },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setInputMode(tab.id as typeof inputMode)}
                  className={`py-2.5 px-2 rounded-xl text-xs font-medium transition-all cursor-pointer ${
                    inputMode === tab.id
                      ? "bg-white text-[#1D1D1F] shadow-xs"
                      : "text-[#6E6E73] hover:text-[#1D1D1F]"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <form onSubmit={handleLaunch} className="space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-[#6E6E73] mb-1.5">
                    Project Name *
                  </label>
                  <input
                    type="text"
                    value={projectName}
                    onChange={(e) => setProjectName(e.target.value)}
                    placeholder="e.g. Core Treasury Engine"
                    className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3.5 py-2.5 text-sm focus:outline-none focus:border-[#0071E3] focus:ring-4 focus:ring-[#0071E3]/15"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#6E6E73] mb-1.5">
                    Target Language
                  </label>
                  <select
                    value={language}
                    onChange={(e) => setLanguage(e.target.value)}
                    className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3.5 py-2.5 text-sm focus:outline-none focus:border-[#0071E3]"
                  >
                    <option value="typescript">TypeScript (Node / Web)</option>
                    <option value="go">Go (1.23+)</option>
                    <option value="python">Python (FastAPI / Async)</option>
                    <option value="java">Java (Spring Boot / Maven)</option>
                    <option value="csharp">C# (.NET 8)</option>
                    <option value="cpp">C++ (CMake / C++17)</option>
                  </select>
                </div>
              </div>

              {inputMode === "import" ? (
                <div>
                  <label className="block text-xs font-medium text-[#6E6E73] mb-1.5">
                    GitHub Repository HTTPS URL *
                  </label>
                  <input
                    type="url"
                    value={importRepoUrl}
                    onChange={(e) => setImportRepoUrl(e.target.value)}
                    placeholder="https://github.com/owner/repository"
                    className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3.5 py-2.5 text-sm focus:outline-none focus:border-[#0071E3] focus:ring-4 focus:ring-[#0071E3]/15"
                    required
                  />
                  <p className="text-[11px] text-[#86868B] mt-1.5">
                    Imported directly via GitHub REST Trees &amp; Blobs API (no local git binary required).
                  </p>
                </div>
              ) : (
                <>
                  <div>
                    <label className="block text-xs font-medium text-[#6E6E73] mb-1.5">
                      {inputMode === "enterprise_architecture"
                        ? "Executive Summary & Additional Instructions"
                        : "Application Prompt *"}
                    </label>
                    <textarea
                      rows={4}
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      placeholder={
                        inputMode === "enterprise_architecture"
                          ? "Describe the business goals, workflows, or specific endpoints to prioritize alongside the Enterprise Architecture canvas below..."
                          : "Describe the enterprise application you want Valkyrie to architect, build, audit, and document..."
                      }
                      className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3.5 py-2.5 text-sm focus:outline-none focus:border-[#0071E3] focus:ring-4 focus:ring-[#0071E3]/15"
                    />
                  </div>

                  {/* Enterprise Architecture Canvas */}
                  {inputMode === "enterprise_architecture" && (
                    <div className="rounded-2xl bg-[#FAFAFC] border border-black/[0.06] p-4 sm:p-5 space-y-4">
                      <div className="flex items-center justify-between">
                        <h3 className="text-xs font-semibold uppercase tracking-wider text-[#1D1D1F]">
                          Enterprise Architecture Specification
                        </h3>
                        <span className="text-[11px] text-[#6E6E73]">Enforced across all agent waves</span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[11px] font-medium text-[#6E6E73] mb-1">
                            Business Domain
                          </label>
                          <input
                            type="text"
                            value={eaDomain}
                            onChange={(e) => setEaDomain(e.target.value)}
                            placeholder="e.g. Financial Treasury, Healthcare, Logistics"
                            className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3 py-2 text-xs"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-[#6E6E73] mb-1">
                            Architecture Style
                          </label>
                          <select
                            value={eaStyle}
                            onChange={(e) =>
                              setEaStyle(e.target.value as NonNullable<EnterpriseArchitectureInput["architectureStyle"]>)
                            }
                            className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3 py-2 text-xs"
                          >
                            <option value="modular_monolith">Modular Monolith</option>
                            <option value="hexagonal">Hexagonal (Ports &amp; Adapters)</option>
                            <option value="microservices">Microservices</option>
                            <option value="event_driven">Event-Driven</option>
                            <option value="serverless">Serverless / Cloud-Native</option>
                          </select>
                        </div>
                      </div>

                      <div>
                        <label className="block text-[11px] font-medium text-[#6E6E73] mb-1">
                          Bounded Contexts &amp; Core Domain Services
                        </label>
                        <textarea
                          rows={2}
                          value={eaBoundedContexts}
                          onChange={(e) => setEaBoundedContexts(e.target.value)}
                          placeholder="e.g. Identity & Tenants, Ledger Accounts, Settlement Engine, Audit Trail"
                          className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3 py-2 text-xs"
                        />
                      </div>

                      <div>
                        <label className="block text-[11px] font-medium text-[#6E6E73] mb-1.5">
                          Compliance &amp; Regulatory Frameworks
                        </label>
                        <div className="flex flex-wrap gap-1.5">
                          {COMPLIANCE_OPTIONS.map((fw) => {
                            const active = eaCompliance.includes(fw);
                            return (
                              <button
                                key={fw}
                                type="button"
                                onClick={() => toggleCompliance(fw)}
                                className={`px-3 py-1 rounded-full text-[11px] font-medium border transition-colors cursor-pointer ${
                                  active
                                    ? "bg-[#1D1D1F] text-white border-[#1D1D1F]"
                                    : "bg-white text-[#6E6E73] border-[#D2D2D7] hover:border-[#1D1D1F]"
                                }`}
                              >
                                {fw}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[11px] font-medium text-[#6E6E73] mb-1">
                            Auth &amp; Security Strategy
                          </label>
                          <input
                            type="text"
                            value={eaAuthStrategy}
                            onChange={(e) => setEaAuthStrategy(e.target.value)}
                            className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3 py-2 text-xs"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-[#6E6E73] mb-1">
                            SLA &amp; NFR Targets
                          </label>
                          <input
                            type="text"
                            value={eaSlaTargets}
                            onChange={(e) => setEaSlaTargets(e.target.value)}
                            className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3 py-2 text-xs"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-[#6E6E73] mb-1">
                            Integration Patterns
                          </label>
                          <input
                            type="text"
                            value={eaIntegrations}
                            onChange={(e) => setEaIntegrations(e.target.value)}
                            className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3 py-2 text-xs"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-[#6E6E73] mb-1">
                            Data Governance
                          </label>
                          <input
                            type="text"
                            value={eaDataGovernance}
                            onChange={(e) => setEaDataGovernance(e.target.value)}
                            className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3 py-2 text-xs"
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Architecture / Spec Document Upload */}
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="text-xs font-medium text-[#6E6E73]">
                        Attach Architecture Specs (PDF, Markdown, OpenAPI YAML/JSON, Mermaid, SQL)
                      </label>
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="text-xs font-medium text-[#0071E3] hover:underline cursor-pointer"
                      >
                        + Upload Files
                      </button>
                      <input
                        ref={fileInputRef}
                        type="file"
                        multiple
                        accept=".pdf,.md,.txt,.yaml,.yml,.json,.mmd,.sql,.proto"
                        onChange={(e) => handleDocUpload(e.target.files)}
                        className="hidden"
                      />
                    </div>
                    {attachedDocs.length > 0 && (
                      <div className="flex flex-wrap gap-2">
                        {attachedDocs.map((doc) => (
                          <div
                            key={doc.id}
                            className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-[#F5F5F7] border border-black/[0.06] text-xs"
                          >
                            <span className="font-medium text-[#1D1D1F]">{doc.name}</span>
                            {doc.loading && <span className="text-[#0071E3]">Parsing…</span>}
                            {doc.error && <span className="text-red-600">{doc.error}</span>}
                            <button
                              type="button"
                              onClick={() =>
                                setAttachedDocs((prev) => prev.filter((x) => x.id !== doc.id))
                              }
                              className="text-[#86868B] hover:text-[#1D1D1F] cursor-pointer"
                            >
                              ✕
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}

              {/* Cloud / DB / Scope / Budget */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-[#6E6E73] mb-1">Cloud Target</label>
                  <select
                    value={cloud}
                    onChange={(e) => setCloud(e.target.value)}
                    className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3 py-2 text-xs"
                  >
                    <option value="vercel">Vercel</option>
                    <option value="aws">AWS</option>
                    <option value="gcp">GCP</option>
                    <option value="azure">Azure</option>
                    <option value="onprem">On-Prem / K8s</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-[#6E6E73] mb-1">Database</label>
                  <select
                    value={dbPlatform}
                    onChange={(e) => setDbPlatform(e.target.value)}
                    className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3 py-2 text-xs"
                  >
                    <option value="postgresql">PostgreSQL</option>
                    <option value="mysql">MySQL</option>
                    <option value="mongodb">MongoDB</option>
                    <option value="redis">Redis</option>
                    <option value="none">Stateless / None</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-[#6E6E73] mb-1">Scope</label>
                  <select
                    value={projectScope}
                    onChange={(e) => setProjectScope(e.target.value as "small" | "medium" | "large")}
                    className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3 py-2 text-xs"
                  >
                    <option value="small">Small (5-8 files)</option>
                    <option value="medium">Medium (8-12 files)</option>
                    <option value="large">Enterprise (12-18 files)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-[#6E6E73] mb-1">Topology</label>
                  <select
                    value={workspaceTopology}
                    onChange={(e) =>
                      setWorkspaceTopology(e.target.value as "single_service" | "monorepo")
                    }
                    className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3 py-2 text-xs"
                  >
                    <option value="single_service">Single Service</option>
                    <option value="monorepo">Multi-Service Monorepo</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-[#6E6E73] mb-1">Budget Cap ($)</label>
                  <input
                    type="number"
                    step="0.50"
                    min="0"
                    value={budgetUsd}
                    onChange={(e) => setBudgetUsd(e.target.value)}
                    className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3 py-2 text-xs"
                  />
                </div>
              </div>

              {inputMode !== "import" && (
                <div className="space-y-3">
                  <div>
                    <label className="block text-[11px] font-medium text-[#6E6E73] mb-1">
                      Optional GitHub Target Repo (for automated PR delivery)
                    </label>
                    <input
                      type="url"
                      value={vcsRepoUrl}
                      onChange={(e) => setVcsRepoUrl(e.target.value)}
                      placeholder="https://github.com/org/repo"
                      className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3.5 py-2 text-xs"
                    />
                  </div>

                  <label className="flex items-start gap-3 p-3.5 rounded-2xl bg-[#FAFAFC] border border-black/[0.06] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autopilot}
                      onChange={(e) => setAutopilot(e.target.checked)}
                      className="mt-0.5 w-4 h-4"
                    />
                    <div>
                      <div className="text-xs font-semibold text-[#1D1D1F]">
                        One-Shot Autopilot Mode (Skip Spec Approval Pause)
                      </div>
                      <div className="text-[11px] text-[#6E6E73]">
                        When unchecked, Valkyrie pauses durably at zero cost after Planning &amp; OpenAPI
                        synthesis so you can inspect or revise specs before code generation.
                      </div>
                    </div>
                  </label>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting || user?.role === "viewer"}
                className="w-full py-3.5 rounded-full bg-[#0071E3] hover:bg-[#0077ED] text-white text-sm font-medium shadow-xs transition-all disabled:opacity-50 cursor-pointer"
              >
                {submitting
                  ? "Launching Durable Workflow…"
                  : inputMode === "import"
                    ? "Import & Index Repository"
                    : "Synthesize Enterprise Application"}
              </button>
            </form>
          </section>

          {/* Projects List */}
          <section className="lg:col-span-5 bg-white border border-black/[0.06] rounded-3xl p-6 shadow-[0_2px_20px_rgba(0,0,0,0.04)] space-y-4">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-base font-semibold tracking-[-0.02em]">Workspaces ({projects.length})</h2>
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter workspaces…"
                className="w-44 bg-[#F5F5F7] border border-black/[0.06] rounded-full px-3.5 py-1.5 text-xs focus:outline-none focus:bg-white focus:border-[#0071E3]"
              />
            </div>

            {filteredProjects.length === 0 ? (
              <div className="py-12 text-center rounded-2xl border border-dashed border-[#D2D2D7] bg-[#FAFAFC]">
                <p className="text-sm font-medium text-[#1D1D1F]">No workspaces yet</p>
                <p className="text-xs text-[#86868B] mt-1">
                  Pick a Starter Blueprint or enter a prompt / Enterprise Architecture to begin.
                </p>
              </div>
            ) : (
              <div className="space-y-2.5 max-h-[640px] overflow-y-auto custom-scrollbar pr-1">
                {filteredProjects.map((proj) => (
                  <div
                    key={proj.id}
                    onClick={() => router.push(`/project/${proj.id}`)}
                    className="group rounded-2xl border border-black/[0.06] hover:border-[#0071E3]/40 bg-[#FAFAFC] hover:bg-white p-4 transition-all cursor-pointer space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-semibold text-sm text-[#1D1D1F] truncate">
                          {proj.name}
                        </div>
                        <div className="text-[11px] text-[#6E6E73] mt-0.5">
                          {proj.language} • {proj.cloud} • {proj.fileCount} files • $
                          {proj.costUSD.toFixed(3)}
                        </div>
                      </div>
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-[10px] font-semibold uppercase border shrink-0 ${statusStyle(
                          proj.status
                        )}`}
                      >
                        {proj.status.replace(/_/g, " ")}
                      </span>
                    </div>

                    <div className="flex items-center justify-between pt-1">
                      <span className="text-[10px] font-medium text-[#86868B] uppercase">
                        {proj.inputMode === "enterprise_architecture"
                          ? "Enterprise Architecture"
                          : proj.inputMode === "import"
                            ? "GitHub Import"
                            : "One-Shot Prompt"}
                      </span>
                      {user?.role !== "viewer" && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setPendingDelete(proj);
                          }}
                          className="text-[11px] text-[#86868B] hover:text-red-600 transition-colors cursor-pointer"
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}
