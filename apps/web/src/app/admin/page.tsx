"use client";

import React, { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { ORCHESTRATOR_URL } from "@/lib/config";
import { generateSecureRandomHex, getUserSession, type UserSession } from "@/lib/auth";

interface Company {
  id: string;
  name: string;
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
  const [apiKey, setApiKey] = useState("valk_live_8f3d...9c2d");
  const [gitStatus] = useState("Connected (GitHub App)");
  const [selectedModel, setSelectedModel] = useState("claude-sonnet-5");
  const [selectedProvider, setSelectedProvider] = useState("anthropic");
  const [googleApiKey, setGoogleApiKey] = useState("");
  const [anthropicApiKey, setAnthropicApiKey] = useState("");
  const [openaiApiKey, setOpenaiApiKey] = useState("");
  const [ollamaIp, setOllamaIp] = useState("http://localhost:11434");
  const [settingsLoading, setSettingsLoading] = useState(false);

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
        setGoogleApiKey(data.googleApiKey || "");
        setAnthropicApiKey(data.anthropicApiKey || "");
        setOpenaiApiKey(data.openaiApiKey || "");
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
          ollamaIp
        })
      });
      if (response.ok) {
        alert("System AI Swarm settings updated successfully!");
      } else {
        const data = await response.json();
        alert(data.error || "Failed to update settings.");
      }
    } catch (err) {
      console.error("Error saving settings:", err);
      alert("Error saving settings.");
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
        alert("Company created successfully!");
        setNewCompanyName("");
        setNewCompanyId("");
        fetchAdminLists(token);
      } else {
        const err = await response.json();
        alert(err.error || "Failed to create company.");
      }
    } catch (err) {
      console.error("Error creating company:", err);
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
          role: newUserRole,
          tenantId: newUserTenantId
        })
      });
      if (response.ok) {
        alert("User created successfully!");
        setNewUserEmail("");
        setNewUserName("");
        fetchAdminLists(token);
      } else {
        const err = await response.json();
        alert(err.error || "Failed to create user.");
      }
    } catch (err) {
      console.error("Error creating user:", err);
    } finally {
      setCreatingUser(false);
    }
  };

  const selectCompany = async (company: Company) => {
    setSelectedCompanyDetail(company);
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

  const rotateApiKey = () => {
    const prefix = generateSecureRandomHex(3);
    const suffix = generateSecureRandomHex(2);
    setApiKey(`valk_live_${prefix}...${suffix}`);
    alert("Mock API Key Rotated successfully!");
  };

  const verifyAdminSession = async (token: string) => {
    try {
      const response = await fetch(`${ORCHESTRATOR_URL}/api/admin/stats`, {
        headers: {
          "Authorization": `Bearer ${token}`
        }
      });
      if (response.status === 401 || response.status === 403) {
        router.push("/dashboard");
      }
    } catch (err) {
      console.error("Error verifying admin session:", err);
    }
  };

  useEffect(() => {
    const session = getUserSession();
    if (!session) {
      router.push("/login");
      return;
    }
    if (session.role !== "admin") {
      alert("Forbidden: Admin privileges are required to access this panel.");
      router.push("/dashboard");
      return;
    }
    setUser(session);

    const token = localStorage.getItem("token");
    if (token) {
      void verifyAdminSession(token);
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

        {/* Row 1: Repository Authorization & API Secret Key */}
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white border border-black/[0.06] rounded-3xl p-6 shadow-[0_2px_16px_rgba(0,0,0,0.04)] flex flex-col justify-between">
            <div>
              <h3 className="text-xs font-medium text-[#86868B] uppercase tracking-wider mb-1.5">Repository Authorization</h3>
              <p className="text-xl font-semibold text-emerald-700">{gitStatus}</p>
            </div>
            <div className="mt-4 text-xs text-[#6E6E73]">
              <p>Repository connection is active. Commits and issues will be posted on behalf of Valkyrie.</p>
            </div>
          </div>

          <div className="bg-white border border-black/[0.06] rounded-3xl p-6 shadow-[0_2px_16px_rgba(0,0,0,0.04)] flex flex-col justify-between">
            <div>
              <h3 className="text-xs font-medium text-[#86868B] uppercase tracking-wider mb-1.5">API Secret Key</h3>
              <p className="text-xl font-mono font-semibold text-[#1D1D1F]">{apiKey}</p>
            </div>
            <div className="mt-4 text-xs">
              <button
                type="button"
                onClick={rotateApiKey}
                className="text-[#0071E3] hover:text-[#0077ED] hover:underline cursor-pointer font-medium"
              >
                Rotate API key
              </button>
            </div>
          </div>
        </section>

        {/* AI Global Configuration Section */}
        <section className="bg-white border border-black/[0.06] rounded-3xl p-7 shadow-[0_2px_16px_rgba(0,0,0,0.04)]">
          <h2 className="text-xl font-semibold tracking-[-0.02em] text-[#1D1D1F] mb-1.5">Swarm AI Engine Configuration</h2>
          <p className="text-[#6E6E73] text-sm mb-6">Select the LLM provider and model deployed for multi-agent planning, synthesis, and verification runs.</p>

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
                    <label className="block text-xs font-medium text-[#6E6E73] mb-1.5">Google API Key</label>
                    <input
                      type="password"
                      value={googleApiKey}
                      onChange={(e) => setGoogleApiKey(e.target.value)}
                      placeholder="AIzaSy..."
                      className={`${inputClass} font-mono`}
                    />
                  </div>
                )}
                {selectedProvider === "anthropic" && (
                  <div>
                    <label className="block text-xs font-medium text-[#6E6E73] mb-1.5">Anthropic API Key</label>
                    <input
                      type="password"
                      value={anthropicApiKey}
                      onChange={(e) => setAnthropicApiKey(e.target.value)}
                      placeholder="sk-ant-..."
                      className={`${inputClass} font-mono`}
                    />
                  </div>
                )}
                {selectedProvider === "openai" && (
                  <div>
                    <label className="block text-xs font-medium text-[#6E6E73] mb-1.5">OpenAI API Key</label>
                    <input
                      type="password"
                      value={openaiApiKey}
                      onChange={(e) => setOpenaiApiKey(e.target.value)}
                      placeholder="sk-..."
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
              <div className="max-h-[220px] overflow-y-auto custom-scrollbar space-y-2 pr-1">
                {usersList.map((u) => (
                  <div key={u.id} className="flex justify-between items-center bg-[#FAFAFC] border border-black/[0.06] p-3 rounded-xl text-xs">
                    <div>
                      <p className="font-semibold text-[#1D1D1F]">{u.email}</p>
                      {u.name && <p className="text-[11px] text-[#6E6E73]">{u.name}</p>}
                    </div>
                    <div className="text-right">
                      <span className="text-[10px] uppercase font-semibold px-2 py-0.5 rounded-full bg-[#0071E3]/[0.08] border border-[#0071E3]/20 text-[#0071E3] font-mono mr-2">
                        {u.role}
                      </span>
                      <span className="font-mono text-[11px] text-[#86868B]">{u.tenant?.name || u.tenantId}</span>
                    </div>
                  </div>
                ))}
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
                <span className="text-xs text-[#86868B] font-medium">Associated Projects</span>
                <p className="text-lg font-semibold text-[#0071E3] mt-1">{selectedCompanyProjects.length}</p>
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
