"use client";

import React, { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { ORCHESTRATOR_URL } from "@/lib/config";
import { getUserSession, type UserSession } from "@/lib/auth";
import { useToast, ToastStack, ConfirmDialog } from "@/components/AppleFeedback";

interface AdminStats {
  projectCount: number;
  runsCount: number;
  totalCostUSD: number;
  totalTokens: number;
  activeProvider?: string;
  activeModel?: string;
}

interface Company {
  id: string;
  name: string;
  monthlyBudgetUsd?: number | null;
  createdAt: string;
}

interface DbUser {
  id: string;
  email: string;
  name: string | null;
  role: string;
  tenantId: string;
  tenant: {
    name: string;
  };
  createdAt: string;
}

interface Project {
  id: string;
  name: string;
  description: string | null;
  programmingLanguage: string;
  deployTarget: string;
  vcsAuthType: string;
  agentRuns?: Array<{ status: string }>;
}

export default function AdminDashboard() {
  const router = useRouter();
  const [user, setUser] = useState<UserSession | null>(null);
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [selectedModel, setSelectedModel] = useState("claude-sonnet-5");
  const [selectedProvider, setSelectedProvider] = useState("anthropic");
  const [googleApiKey, setGoogleApiKey] = useState("");
  const [anthropicApiKey, setAnthropicApiKey] = useState("");
  const [openaiApiKey, setOpenaiApiKey] = useState("");
  const [hasGoogleApiKey, setHasGoogleApiKey] = useState(false);
  const [hasAnthropicApiKey, setHasAnthropicApiKey] = useState(false);
  const [hasOpenaiApiKey, setHasOpenaiApiKey] = useState(false);
  const [keysEncrypted, setKeysEncrypted] = useState(true);
  const [fallbackProviders, setFallbackProviders] = useState<string[]>(["google", "openai", "anthropic"]);
  const [defaultRunBudgetUsd, setDefaultRunBudgetUsd] = useState("5.00");
  const [ollamaIp, setOllamaIp] = useState("http://localhost:11434");
  const [settingsLoading, setSettingsLoading] = useState(false);
  const [companyBudgetInput, setCompanyBudgetInput] = useState("");
  const [savingCompanyBudget, setSavingCompanyBudget] = useState(false);

  // User edit / delete state + Apple feedback
  const [updatingUserId, setUpdatingUserId] = useState<string | null>(null);
  const [pendingDeleteUser, setPendingDeleteUser] = useState<DbUser | null>(null);
  const [deletingUser, setDeletingUser] = useState(false);
  const { toasts, toast, dismiss } = useToast();

  // Companies and Users state
  const [companies, setCompanies] = useState<Company[]>([]);
  const [usersList, setUsersList] = useState<DbUser[]>([]);

  // Selected company detail state
  const [selectedCompanyDetail, setSelectedCompanyDetail] = useState<Company | null>(null);
  const [selectedCompanyProjects, setSelectedCompanyProjects] = useState<Project[]>([]);
  const [loadingProjects, setLoadingProjects] = useState(false);

  // Forms state
  const [newCompanyName, setNewCompanyName] = useState("");
  const [newCompanyId, setNewCompanyId] = useState("");
  const [creatingCompany, setCreatingCompany] = useState(false);

  const [newUserEmail, setNewUserEmail] = useState("");
  const [newUserName, setNewUserName] = useState("");
  const [newUserPassword, setNewUserPassword] = useState("");
  const [newUserRole, setNewUserRole] = useState("user");
  const [newUserTenantId, setNewUserTenantId] = useState("");
  const [creatingUser, setCreatingUser] = useState(false);

  const fetchSettings = async (token: string) => {
    try {
      const response = await fetch(`${ORCHESTRATOR_URL}/api/admin/settings`, {
        headers: {
          "Authorization": `Bearer ${token}`
        }
      });
      if (response.ok) {
        const data = await response.json();
        setSelectedModel(data.selectedModel);
        setSelectedProvider(data.selectedProvider || "ollama");
        setHasGoogleApiKey(Boolean(data.hasGoogleApiKey));
        setHasAnthropicApiKey(Boolean(data.hasAnthropicApiKey));
        setHasOpenaiApiKey(Boolean(data.hasOpenaiApiKey));
        setKeysEncrypted(data.keysEncrypted !== false);
        if (Array.isArray(data.fallbackProviders)) {
          setFallbackProviders(data.fallbackProviders);
        }
        if (data.defaultRunBudgetUsd !== undefined) {
          setDefaultRunBudgetUsd(String(data.defaultRunBudgetUsd));
        }
        setGoogleApiKey("");
        setAnthropicApiKey("");
        setOpenaiApiKey("");
        setOllamaIp(data.ollamaIp || "http://localhost:11434");
      }
    } catch (err) {
      console.error("Error fetching settings:", err);
    }
  };

  const fetchAdminLists = async (token: string) => {
    try {
      const [resCompanies, resUsers] = await Promise.all([
        fetch(`${ORCHESTRATOR_URL}/api/admin/companies`, {
          headers: { "Authorization": `Bearer ${token}` }
        }),
        fetch(`${ORCHESTRATOR_URL}/api/admin/users`, {
          headers: { "Authorization": `Bearer ${token}` }
        })
      ]);

      if (resCompanies.ok) {
        const data = await resCompanies.json();
        setCompanies(data);
        if (data.length > 0 && !newUserTenantId) {
          setNewUserTenantId(data[0].id);
        }
      }

      if (resUsers.ok) {
        const data = await resUsers.json();
        setUsersList(data);
      }
    } catch (e) {
      console.error("Error fetching companies/users lists:", e);
    }
  };

  const handleModelChange = async (e: React.FormEvent) => {
    e.preventDefault();
    const token = localStorage.getItem("token");
    if (!token) return;

    setSettingsLoading(true);
    try {
      const response = await fetch(`${ORCHESTRATOR_URL}/api/admin/settings`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`
        },
        body: JSON.stringify({
          selectedModel,
          selectedProvider,
          googleApiKey,
          anthropicApiKey,
          openaiApiKey,
          ollamaIp,
          fallbackProviders,
          defaultRunBudgetUsd: defaultRunBudgetUsd === "" ? 0 : Number(defaultRunBudgetUsd)
        })
      });
      if (response.ok) {
        toast("System AI Swarm settings updated successfully.", "success");
        await fetchSettings(token);
        await fetchAdminStats(token);
      } else {
        const data = await response.json();
        toast(data.error || "Failed to update settings.", "error");
      }
    } catch (err) {
      console.error("Error saving settings:", err);
      toast("Error saving settings.", "error");
    } finally {
      setSettingsLoading(false);
    }
  };

  const handleCreateCompany = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCompanyName) return;
    const token = localStorage.getItem("token");
    if (!token) return;

    setCreatingCompany(true);
    try {
      const response = await fetch(`${ORCHESTRATOR_URL}/api/admin/companies`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`
        },
        body: JSON.stringify({
          id: newCompanyId || undefined,
          name: newCompanyName
        })
      });
      if (response.ok) {
        toast(`Company "${newCompanyName}" created successfully.`, "success");
        setNewCompanyName("");
        setNewCompanyId("");
        fetchAdminLists(token);
      } else {
        const err = await response.json();
        toast(err.error || "Failed to create company.", "error");
      }
    } catch (err) {
      console.error("Error creating company:", err);
      toast("Network error while creating company.", "error");
    } finally {
      setCreatingCompany(false);
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUserEmail || !newUserTenantId) return;
    const token = localStorage.getItem("token");
    if (!token) return;

    setCreatingUser(true);
    try {
      const response = await fetch(`${ORCHESTRATOR_URL}/api/admin/users`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`
        },
        body: JSON.stringify({
          email: newUserEmail,
          name: newUserName || undefined,
          password: newUserPassword || undefined,
          role: newUserRole,
          tenantId: newUserTenantId
        })
      });
      if (response.ok) {
        toast(`User "${newUserEmail}" provisioned with ${newUserRole} access.`, "success");
        setNewUserEmail("");
        setNewUserName("");
        setNewUserPassword("");
        fetchAdminLists(token);
      } else {
        const err = await response.json();
        toast(err.error || "Failed to create user.", "error");
      }
    } catch (err) {
      console.error("Error creating user:", err);
      toast("Network error while creating user.", "error");
    } finally {
      setCreatingUser(false);
    }
  };

  const handleUpdateUserRole = async (targetUser: DbUser, newRole: string) => {
    const token = localStorage.getItem("token");
    if (!token) return;
    setUpdatingUserId(targetUser.id);
    try {
      const response = await fetch(`${ORCHESTRATOR_URL}/api/admin/users/${targetUser.id}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`
        },
        body: JSON.stringify({ role: newRole })
      });
      if (response.ok) {
        const updated = await response.json();
        setUsersList((prev) => prev.map((u) => (u.id === targetUser.id ? updated : u)));
        toast(`Updated ${targetUser.email} role to ${newRole}.`, "success");
      } else {
        const err = await response.json();
        toast(err.error || "Failed to update user role.", "error");
      }
    } catch (err) {
      console.error("Error updating user role:", err);
      toast("Network error while updating user role.", "error");
    } finally {
      setUpdatingUserId(null);
    }
  };

  const handleConfirmDeleteUser = async () => {
    if (!pendingDeleteUser) return;
    const token = localStorage.getItem("token");
    if (!token) return;
    setDeletingUser(true);
    try {
      const response = await fetch(`${ORCHESTRATOR_URL}/api/admin/users/${pendingDeleteUser.id}`, {
        method: "DELETE",
        headers: { "Authorization": `Bearer ${token}` }
      });
      if (response.ok) {
        setUsersList((prev) => prev.filter((u) => u.id !== pendingDeleteUser.id));
        toast(`Removed user ${pendingDeleteUser.email}.`, "success");
        setPendingDeleteUser(null);
      } else {
        const err = await response.json();
        toast(err.error || "Failed to delete user.", "error");
      }
    } catch (err) {
      console.error("Error deleting user:", err);
      toast("Network error while deleting user.", "error");
    } finally {
      setDeletingUser(false);
    }
  };

  const selectCompany = async (company: Company) => {
    setSelectedCompanyDetail(company);
    setCompanyBudgetInput(company.monthlyBudgetUsd !== null && company.monthlyBudgetUsd !== undefined ? String(company.monthlyBudgetUsd) : "");
    const token = localStorage.getItem("token");
    if (!token) return;

    setLoadingProjects(true);
    try {
      const response = await fetch(`${ORCHESTRATOR_URL}/api/admin/companies/${company.id}/projects`, {
        headers: { "Authorization": `Bearer ${token}` }
      });
      if (response.ok) {
        const data = await response.json();
        setSelectedCompanyProjects(data);
      }
    } catch (e) {
      console.error("Error fetching company projects:", e);
    } finally {
      setLoadingProjects(false);
    }
  };

  const handleSaveCompanyBudget = async () => {
    if (!selectedCompanyDetail) return;
    const token = localStorage.getItem("token");
    if (!token) return;
    setSavingCompanyBudget(true);
    try {
      const res = await fetch(`${ORCHESTRATOR_URL}/api/admin/companies/${selectedCompanyDetail.id}/budget`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`
        },
        body: JSON.stringify({
          monthlyBudgetUsd: companyBudgetInput.trim() === "" ? null : Number(companyBudgetInput)
        })
      });
      if (res.ok) {
        const updated = await res.json();
        setSelectedCompanyDetail(updated);
        setCompanies((prev) => prev.map((c) => (c.id === updated.id ? { ...c, monthlyBudgetUsd: updated.monthlyBudgetUsd } : c)));
        toast(`Updated monthly budget cap for ${updated.name}.`, "success");
      } else {
        const err = await res.json().catch(() => ({}));
        toast(err.error || "Failed to save company budget.", "error");
      }
    } catch {
      toast("Network error while saving company budget.", "error");
    } finally {
      setSavingCompanyBudget(false);
    }
  };

  const toggleFallbackProvider = (prov: string) => {
    setFallbackProviders((prev) =>
      prev.includes(prov) ? prev.filter((p) => p !== prov) : [...prev, prov]
    );
  };

  const fetchAdminStats = async (token: string) => {
    try {
      const response = await fetch(`${ORCHESTRATOR_URL}/api/admin/stats`, {
        headers: {
          "Authorization": `Bearer ${token}`
        }
      });
      if (response.status === 401 || response.status === 403) {
        router.push("/dashboard");
        return;
      }
      if (response.ok) {
        const data = await response.json();
        setStats({
          projectCount: Number(data.projectCount) || 0,
          runsCount: Number(data.runsCount) || 0,
          totalCostUSD: Number(data.totalCostUSD) || 0,
          totalTokens: Number(data.totalTokens) || 0,
          activeProvider: data.activeProvider,
          activeModel: data.activeModel
        });
      }
    } catch (err) {
      console.error("Error fetching admin stats:", err);
    }
  };

  useEffect(() => {
    const session = getUserSession();
    if (!session) {
      router.push("/login");
      return;
    }
    if (session.role !== "admin") {
      router.push("/dashboard");
      return;
    }
    setUser(session);

    const token = localStorage.getItem("token");
    if (token) {
      void fetchAdminStats(token);
      void fetchSettings(token);
      void fetchAdminLists(token);
    }
  }, [router]);

  const handleLogout = () => {
    localStorage.removeItem("token");
    router.push("/login");
  };

  const inputClass = "w-full bg-white border border-[#D2D2D7] rounded-xl px-3.5 py-2.5 text-sm text-[#1D1D1F] placeholder:text-[#86868B] focus:outline-none focus:border-[#0071E3] focus:ring-4 focus:ring-[#0071E3]/15 transition-all";
  const compactInputClass = "w-full bg-white border border-[#D2D2D7] rounded-xl px-3 py-2 text-xs text-[#1D1D1F] placeholder:text-[#86868B] focus:outline-none focus:border-[#0071E3] focus:ring-4 focus:ring-[#0071E3]/15 transition-all";

  if (!user || user.role !== "admin") {
    return (
      <div className="min-h-screen bg-[#F5F5F7] text-[#1D1D1F] flex items-center justify-center font-sans">
        <div className="text-center space-y-4">
          <div className="w-9 h-9 rounded-full border-2 border-[#E5E5EA] border-t-[#0071E3] animate-spin mx-auto" />
          <p className="text-sm text-[#6E6E73]">Verifying administrator credentials...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F5F5F7] text-[#1D1D1F] font-sans">
      <ToastStack toasts={toasts} onDismiss={dismiss} />
      <ConfirmDialog
        open={Boolean(pendingDeleteUser)}
        title="Remove Provisioned User?"
        description={
          pendingDeleteUser
            ? `Are you sure you want to remove ${pendingDeleteUser.email} from ${pendingDeleteUser.tenant?.name || pendingDeleteUser.tenantId}? They will immediately lose access.`
            : ""
        }
        confirmLabel="Remove User"
        destructive
        busy={deletingUser}
        onConfirm={handleConfirmDeleteUser}
        onCancel={() => setPendingDeleteUser(null)}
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
            <a href="/dashboard" className="hover:text-[#1D1D1F] transition-colors">Dashboard</a>
            <a href="/admin" className="text-[#0071E3] font-semibold transition-colors">Administration</a>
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

      {/* Main Content */}
      <main className="max-w-7xl mx-auto px-6 py-10 space-y-8">

        {/* Row 1: Live Platform Telemetry KPIs */}
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="text-2xl font-semibold tracking-[-0.025em] text-[#1D1D1F]">Platform Telemetry</h1>
              <p className="text-xs text-[#6E6E73] mt-0.5">Live orchestrator usage aggregated from persisted project and swarm run records.</p>
            </div>
            <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-white border border-black/[0.06] shadow-xs text-xs">
              <span className="w-2 h-2 rounded-full bg-emerald-500" />
              <span className="text-[#6E6E73]">Active Engine:</span>
              <span className="font-mono font-semibold text-[#1D1D1F]">
                {(stats?.activeProvider || selectedProvider).toUpperCase()} / {stats?.activeModel || selectedModel}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            <div className="bg-white border border-black/[0.06] rounded-3xl p-6 shadow-[0_2px_16px_rgba(0,0,0,0.04)]">
              <h3 className="text-xs font-medium text-[#86868B] uppercase tracking-wider">Total Projects</h3>
              <p className="text-3xl font-semibold tracking-tight text-[#1D1D1F] mt-2">
                {stats ? stats.projectCount.toLocaleString() : "—"}
              </p>
              <p className="text-xs text-[#6E6E73] mt-1.5">Across {companies.length} registered {companies.length === 1 ? "company" : "companies"}</p>
            </div>

            <div className="bg-white border border-black/[0.06] rounded-3xl p-6 shadow-[0_2px_16px_rgba(0,0,0,0.04)]">
              <h3 className="text-xs font-medium text-[#86868B] uppercase tracking-wider">Pipeline Runs</h3>
              <p className="text-3xl font-semibold tracking-tight text-[#1D1D1F] mt-2">
                {stats ? stats.runsCount.toLocaleString() : "—"}
              </p>
              <p className="text-xs text-[#6E6E73] mt-1.5">Tracked multi-agent executions</p>
            </div>

            <div className="bg-white border border-black/[0.06] rounded-3xl p-6 shadow-[0_2px_16px_rgba(0,0,0,0.04)]">
              <h3 className="text-xs font-medium text-[#86868B] uppercase tracking-wider">Total Tokens</h3>
              <p className="text-3xl font-semibold tracking-tight text-[#0071E3] mt-2 font-mono">
                {stats ? stats.totalTokens.toLocaleString() : "—"}
              </p>
              <p className="text-xs text-[#6E6E73] mt-1.5">Prompt &amp; completion tokens</p>
            </div>

            <div className="bg-white border border-black/[0.06] rounded-3xl p-6 shadow-[0_2px_16px_rgba(0,0,0,0.04)]">
              <h3 className="text-xs font-medium text-[#86868B] uppercase tracking-wider">Estimated Spend</h3>
              <p className="text-3xl font-semibold tracking-tight text-emerald-700 mt-2 font-mono">
                {stats ? `$${stats.totalCostUSD.toFixed(4)}` : "—"}
              </p>
              <p className="text-xs text-[#6E6E73] mt-1.5">Cumulative LLM inference cost</p>
            </div>
          </div>
        </section>

        {/* AI Global Configuration Section */}
        <section className="bg-white border border-black/[0.06] rounded-3xl p-7 shadow-[0_2px_16px_rgba(0,0,0,0.04)]">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
            <h2 className="text-xl font-semibold tracking-[-0.02em] text-[#1D1D1F]">Swarm AI Engine Configuration</h2>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200/80 text-[11px] font-medium text-emerald-700">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
              {keysEncrypted ? "AES-256-GCM Encrypted Vault" : "Vault Ready (Save to Encrypt)"}
            </span>
          </div>
          <p className="text-[#6E6E73] text-sm mb-6">Select the primary LLM provider, automatic cross-provider failover chain, and default per-run USD spend guard.</p>

          <form onSubmit={handleModelChange} className="space-y-6 max-w-4xl">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div>
                <label className="block text-xs font-medium text-[#6E6E73] mb-1.5">AI Provider</label>
                <select
                  value={selectedProvider}
                  onChange={(e) => {
                    const prov = e.target.value;
                    setSelectedProvider(prov);
                    if (prov === "google") setSelectedModel("gemini-2.5-flash");
                    else if (prov === "anthropic") setSelectedModel("claude-3-5-sonnet-20241022");
                    else if (prov === "openai") setSelectedModel("gpt-4o");
                    else if (prov === "ollama") setSelectedModel("qwen3-coder:latest");
                  }}
                  className={inputClass}
                >
                  <option value="google">Google Gemini API</option>
                  <option value="anthropic">Anthropic Claude API</option>
                  <option value="openai">OpenAI GPT API</option>
                  <option value="ollama">Ollama (Local Swarm Inference)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#6E6E73] mb-1.5">Active LLM Model</label>
                <input
                  type="text"
                  value={selectedModel}
                  onChange={(e) => setSelectedModel(e.target.value)}
                  placeholder="e.g. gemini-2.5-flash"
                  className={`${inputClass} font-mono`}
                />
                {/* Model Presets */}
                <div className="flex flex-wrap gap-1.5 mt-2.5">
                  {(selectedProvider === "google"
                    ? ["gemini-3.6-flash", "gemini-2.5-flash", "gemini-2.5-pro"]
                    : selectedProvider === "anthropic"
                    ? ["claude-sonnet-5", "claude-3-5-sonnet-20241022", "claude-3-7-sonnet-20250219"]
                    : selectedProvider === "openai"
                    ? ["gpt-5.6-luna", "gpt-4o", "gpt-4o-mini"]
                    : ["qwen3-coder:latest", "llama3.3", "codellama"]
                  ).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setSelectedModel(m)}
                      className={`px-2.5 py-1 rounded-full text-[11px] font-mono border transition-all cursor-pointer ${
                        selectedModel === m
                          ? "bg-[#0071E3]/[0.1] text-[#0071E3] border-[#0071E3]/30 font-semibold"
                          : "bg-[#F5F5F7] text-[#6E6E73] border-black/[0.06] hover:text-[#1D1D1F] hover:bg-[#E8E8ED]"
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {selectedProvider !== "ollama" ? (
              <div className="grid grid-cols-1 gap-4">
                {selectedProvider === "google" && (
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="block text-xs font-medium text-[#6E6E73]">Google API Key</label>
                      {hasGoogleApiKey && (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200/80 text-[11px] font-medium text-emerald-700">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                          Configured
                        </span>
                      )}
                    </div>
                    <input
                      type="password"
                      value={googleApiKey}
                      onChange={(e) => setGoogleApiKey(e.target.value)}
                      placeholder={hasGoogleApiKey ? "Configured — leave blank to keep existing key, or enter new key" : "AIzaSy..."}
                      className={`${inputClass} font-mono`}
                    />
                  </div>
                )}
                {selectedProvider === "anthropic" && (
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="block text-xs font-medium text-[#6E6E73]">Anthropic API Key</label>
                      {hasAnthropicApiKey && (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200/80 text-[11px] font-medium text-emerald-700">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                          Configured
                        </span>
                      )}
                    </div>
                    <input
                      type="password"
                      value={anthropicApiKey}
                      onChange={(e) => setAnthropicApiKey(e.target.value)}
                      placeholder={hasAnthropicApiKey ? "Configured — leave blank to keep existing key, or enter new key" : "sk-ant-..."}
                      className={`${inputClass} font-mono`}
                    />
                  </div>
                )}
                {selectedProvider === "openai" && (
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="block text-xs font-medium text-[#6E6E73]">OpenAI API Key</label>
                      {hasOpenaiApiKey && (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200/80 text-[11px] font-medium text-emerald-700">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                          Configured
                        </span>
                      )}
                    </div>
                    <input
                      type="password"
                      value={openaiApiKey}
                      onChange={(e) => setOpenaiApiKey(e.target.value)}
                      placeholder={hasOpenaiApiKey ? "Configured — leave blank to keep existing key, or enter new key" : "sk-..."}
                      className={`${inputClass} font-mono`}
                    />
                  </div>
                )}
              </div>
            ) : (
              <div>
                <label className="block text-xs font-medium text-[#6E6E73] mb-1.5">Ollama Connection Endpoint (IP/Domain)</label>
                <input
                  type="text"
                  value={ollamaIp}
                  onChange={(e) => setOllamaIp(e.target.value)}
                  placeholder="http://localhost:11434"
                  className={`${inputClass} font-mono`}
                />
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-2 border-t border-black/[0.06]">
              <div>
                <label className="block text-xs font-medium text-[#6E6E73] mb-2">
                  Automatic Provider Failover Chain
                </label>
                <div className="flex flex-wrap gap-2">
                  {(["google", "anthropic", "openai", "ollama"] as const)
                    .filter((p) => p !== selectedProvider)
                    .map((prov) => {
                      const active = fallbackProviders.includes(prov);
                      return (
                        <button
                          key={prov}
                          type="button"
                          onClick={() => toggleFallbackProvider(prov)}
                          className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-colors cursor-pointer capitalize ${
                            active
                              ? "bg-[#0071E3]/[0.1] text-[#0071E3] border-[#0071E3]/30"
                              : "bg-[#F5F5F7] text-[#6E6E73] border-black/[0.06] hover:text-[#1D1D1F]"
                          }`}
                        >
                          {active ? "✓ " : ""}{prov}
                        </button>
                      );
                    })}
                </div>
                <p className="text-[11px] text-[#86868B] mt-1.5">
                  If the primary provider returns 429/529 or times out, Valkyrie automatically fails over to enabled providers with valid keys.
                </p>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#6E6E73] mb-1.5">
                  Default Per-Run Spend Budget Cap (USD)
                </label>
                <input
                  type="number"
                  min="0"
                  max="10000"
                  step="0.50"
                  value={defaultRunBudgetUsd}
                  onChange={(e) => setDefaultRunBudgetUsd(e.target.value)}
                  placeholder="5.00"
                  className={`${inputClass} font-mono`}
                />
                <p className="text-[11px] text-[#86868B] mt-1.5">
                  Set to 0 for unlimited. Runs pause cleanly at a resumable checkpoint if spend hits this cap.
                </p>
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={settingsLoading}
                className="px-6 py-2.5 rounded-xl bg-[#0071E3] hover:bg-[#0077ED] active:scale-[0.99] text-white font-medium transition-all shadow-sm disabled:opacity-50 text-sm cursor-pointer"
              >
                {settingsLoading ? "Saving Settings..." : "Save AI Swarm Settings"}
              </button>
            </div>
          </form>
        </section>

        {/* Companies & Users Creator Panel */}
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-8">

          {/* Companies Manager */}
          <div className="bg-white border border-black/[0.06] rounded-3xl p-7 shadow-[0_2px_16px_rgba(0,0,0,0.04)] space-y-6">
            <div>
              <h2 className="text-xl font-semibold tracking-[-0.02em] text-[#1D1D1F]">Company Management</h2>
              <p className="text-xs text-[#6E6E73] mt-1">Register tenants to support isolated multi-tenant deployments.</p>
            </div>

            <form onSubmit={handleCreateCompany} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-[#6E6E73] mb-1">Company Name</label>
                  <input
                    type="text"
                    placeholder="e.g. Initech Corp"
                    value={newCompanyName}
                    onChange={(e) => setNewCompanyName(e.target.value)}
                    className={compactInputClass}
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#6E6E73] mb-1">Company ID (Slug)</label>
                  <input
                    type="text"
                    placeholder="e.g. initech"
                    value={newCompanyId}
                    onChange={(e) => setNewCompanyId(e.target.value)}
                    className={`${compactInputClass} font-mono`}
                    required
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={creatingCompany}
                className="w-full py-2.5 rounded-xl bg-[#F5F5F7] hover:bg-[#E8E8ED] border border-black/[0.06] text-xs font-semibold text-[#1D1D1F] transition-all disabled:opacity-50 cursor-pointer"
              >
                {creatingCompany ? "Creating..." : "Create Company"}
              </button>
            </form>

            <div className="border-t border-black/[0.06] pt-4">
              <h3 className="text-xs font-medium text-[#86868B] uppercase tracking-wider mb-3">Registered Companies</h3>
              <div className="max-h-[220px] overflow-y-auto custom-scrollbar space-y-2 pr-1">
                {companies.map((c) => (
                  <div
                    key={c.id}
                    onClick={() => selectCompany(c)}
                    className={`flex justify-between items-center border p-3 rounded-xl text-xs cursor-pointer transition-all ${
                      selectedCompanyDetail?.id === c.id
                        ? "bg-[#0071E3]/[0.06] border-[#0071E3]/40"
                        : "bg-[#FAFAFC] border-black/[0.06] hover:bg-white hover:border-[#D2D2D7]"
                    }`}
                  >
                    <span className="font-semibold text-[#1D1D1F]">{c.name}</span>
                    <span className="font-mono text-[11px] text-[#86868B]">ID: {c.id}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Users Manager */}
          <div className="bg-white border border-black/[0.06] rounded-3xl p-7 shadow-[0_2px_16px_rgba(0,0,0,0.04)] space-y-6">
            <div>
              <h2 className="text-xl font-semibold tracking-[-0.02em] text-[#1D1D1F]">User Management</h2>
              <p className="text-xs text-[#6E6E73] mt-1">Provision team members and assign explicit RBAC roles.</p>
            </div>

            <form onSubmit={handleCreateUser} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-[#6E6E73] mb-1">User Email</label>
                  <input
                    type="email"
                    placeholder="e.g. milton@initech.com"
                    value={newUserEmail}
                    onChange={(e) => setNewUserEmail(e.target.value)}
                    className={compactInputClass}
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#6E6E73] mb-1">Display Name</label>
                  <input
                    type="text"
                    placeholder="e.g. Milton Waddams"
                    value={newUserName}
                    onChange={(e) => setNewUserName(e.target.value)}
                    className={compactInputClass}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#6E6E73] mb-1">RBAC Role</label>
                  <select
                    value={newUserRole}
                    onChange={(e) => setNewUserRole(e.target.value)}
                    className={compactInputClass}
                  >
                    <option value="user">User (Standard Creator)</option>
                    <option value="developer">Developer (Creator)</option>
                    <option value="admin">Admin (All Privileges)</option>
                    <option value="viewer">Viewer (Read-Only Portal)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#6E6E73] mb-1">Company / Tenant</label>
                  <select
                    value={newUserTenantId}
                    onChange={(e) => setNewUserTenantId(e.target.value)}
                    className={compactInputClass}
                  >
                    {companies.map(c => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-[#6E6E73] mb-1">Initial Password (Optional — enables Email &amp; Password sign-in)</label>
                  <input
                    type="password"
                    minLength={8}
                    placeholder="Min 8 characters (leave blank for SSO-only)"
                    value={newUserPassword}
                    onChange={(e) => setNewUserPassword(e.target.value)}
                    className={compactInputClass}
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={creatingUser || companies.length === 0}
                className="w-full py-2.5 rounded-xl bg-[#F5F5F7] hover:bg-[#E8E8ED] border border-black/[0.06] text-xs font-semibold text-[#1D1D1F] transition-all disabled:opacity-50 cursor-pointer"
              >
                {creatingUser ? "Creating..." : "Create User"}
              </button>
            </form>

            <div className="border-t border-black/[0.06] pt-4">
              <h3 className="text-xs font-medium text-[#86868B] uppercase tracking-wider mb-3">Provisioned Users</h3>
              <div className="max-h-[260px] overflow-y-auto custom-scrollbar space-y-2 pr-1">
                {usersList.map((u) => {
                  const isSelf = u.email === user?.username || u.id === user?.username;
                  return (
                    <div key={u.id} className="flex flex-wrap justify-between items-center gap-2 bg-[#FAFAFC] border border-black/[0.06] p-3 rounded-xl text-xs">
                      <div className="min-w-0">
                        <p className="font-semibold text-[#1D1D1F] truncate">{u.email}</p>
                        <p className="text-[11px] text-[#6E6E73] truncate">
                          {u.name ? `${u.name} • ` : ""}<span className="font-mono text-[#86868B]">{u.tenant?.name || u.tenantId}</span>
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <select
                          aria-label={`Role for ${u.email}`}
                          value={u.role}
                          disabled={updatingUserId === u.id}
                          onChange={(e) => handleUpdateUserRole(u, e.target.value)}
                          className="bg-white border border-[#D2D2D7] rounded-full px-2.5 py-1 text-[11px] font-medium text-[#1D1D1F] focus:outline-none focus:border-[#0071E3] disabled:opacity-50 cursor-pointer"
                        >
                          <option value="user">user</option>
                          <option value="developer">developer</option>
                          <option value="admin">admin</option>
                          <option value="viewer">viewer</option>
                        </select>
                        <button
                          type="button"
                          disabled={isSelf}
                          onClick={() => setPendingDeleteUser(u)}
                          title={isSelf ? "Cannot delete your active admin account" : `Remove ${u.email}`}
                          className="px-2 py-1 rounded-full text-[11px] font-medium text-[#86868B] hover:text-red-600 hover:bg-red-50 transition-colors disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </section>

        {/* Selected Company Profile & Associated Project Details */}
        {selectedCompanyDetail && (
          <section className="bg-white border border-black/[0.06] rounded-3xl p-7 shadow-[0_2px_16px_rgba(0,0,0,0.04)] space-y-6 animate-fadeIn">
            <div className="flex justify-between items-center border-b border-black/[0.06] pb-4">
              <div>
                <h3 className="text-xs font-medium text-[#86868B] uppercase tracking-wider mb-1">Company Details</h3>
                <p className="text-2xl font-semibold tracking-[-0.02em] text-[#1D1D1F]">{selectedCompanyDetail.name}</p>
              </div>
              <button
                onClick={() => setSelectedCompanyDetail(null)}
                className="text-xs text-[#6E6E73] hover:text-[#1D1D1F] px-3.5 py-1.5 rounded-full bg-[#F5F5F7] hover:bg-[#E8E8ED] transition-all font-medium cursor-pointer"
              >
                Clear Selection
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-5 text-sm">
              <div className="bg-[#F5F5F7] p-4 rounded-2xl border border-black/[0.04]">
                <span className="text-xs text-[#86868B] font-medium">Tenant Identifier</span>
                <p className="text-base font-mono font-semibold text-[#1D1D1F] mt-1">{selectedCompanyDetail.id}</p>
              </div>
              <div className="bg-[#F5F5F7] p-4 rounded-2xl border border-black/[0.04]">
                <span className="text-xs text-[#86868B] font-medium">Creation Date</span>
                <p className="text-base font-semibold text-[#1D1D1F] mt-1">{new Date(selectedCompanyDetail.createdAt).toLocaleDateString()}</p>
              </div>
              <div className="bg-[#F5F5F7] p-4 rounded-2xl border border-black/[0.04]">
                <span className="text-xs text-[#86868B] font-medium">Monthly Budget Cap (USD)</span>
                <div className="flex items-center gap-2 mt-1.5">
                  <input
                    type="number"
                    min="0"
                    max="100000"
                    step="5"
                    value={companyBudgetInput}
                    onChange={(e) => setCompanyBudgetInput(e.target.value)}
                    placeholder="Unlimited"
                    className="w-full bg-white border border-[#D2D2D7] rounded-xl px-2.5 py-1.5 text-xs font-mono text-[#1D1D1F] focus:outline-none focus:border-[#0071E3]"
                  />
                  <button
                    type="button"
                    disabled={savingCompanyBudget}
                    onClick={handleSaveCompanyBudget}
                    className="px-3 py-1.5 rounded-xl bg-[#0071E3] hover:bg-[#0077ED] text-white text-xs font-medium shrink-0 disabled:opacity-50 cursor-pointer"
                  >
                    {savingCompanyBudget ? "Saving…" : "Save"}
                  </button>
                </div>
              </div>
            </div>

            <div className="space-y-4 pt-2">
              <h4 className="text-xs font-medium text-[#86868B] uppercase tracking-wider">Associated Projects</h4>

              {loadingProjects ? (
                <div className="flex items-center space-x-2 text-xs text-[#6E6E73] py-4">
                  <div className="w-4 h-4 rounded-full border-2 border-[#E5E5EA] border-t-[#0071E3] animate-spin" />
                  <span>Loading projects data...</span>
                </div>
              ) : selectedCompanyProjects.length === 0 ? (
                <p className="text-xs text-[#86868B] italic py-4">No projects have been created for this company yet.</p>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {selectedCompanyProjects.map((p) => (
                    <div
                      key={p.id}
                      onClick={() => router.push(`/project/${p.id}/run`)}
                      className="bg-[#FAFAFC] hover:bg-white border border-black/[0.06] hover:border-[#0071E3]/40 p-4 rounded-2xl cursor-pointer transition-all space-y-3 group hover:shadow-[0_4px_14px_rgba(0,0,0,0.05)]"
                    >
                      <div className="flex justify-between items-start gap-2">
                        <div className="min-w-0">
                          <span className="font-semibold text-[#1D1D1F] group-hover:text-[#0071E3] transition-colors text-sm block truncate">{p.name}</span>
                          <span className="text-[10px] font-mono text-[#86868B] block mt-0.5 truncate">{p.id}</span>
                        </div>
                        <span className="text-[10px] font-mono font-semibold px-2 py-0.5 rounded-full bg-white border border-black/[0.08] text-[#6E6E73] uppercase shrink-0">
                          {p.agentRuns?.[0]?.status || "PLANNING"}
                        </span>
                      </div>
                      <p className="text-xs text-[#6E6E73] line-clamp-2 min-h-[32px]">{p.description || "No description provided."}</p>
                      <div className="flex justify-between items-center text-[11px] text-[#86868B] font-mono border-t border-black/[0.06] pt-3">
                        <span>{p.programmingLanguage} • {p.deployTarget}</span>
                        <span>{p.vcsAuthType === "github_app" ? "Git App" : "Token"}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
