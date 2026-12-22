"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AppHeader, type HeaderUser } from "@/components/AppHeader";
import { ToastStack, useToast } from "@/components/AppleFeedback";

interface AdminStats {
  projectCount: number;
  runsCount: number;
  totalCostUSD: number;
  totalTokens: number;
  activeProvider: string;
  activeModel: string;
  sandboxEnabled: boolean;
}

interface TenantRow {
  id: string;
  name: string;
  monthlyBudgetUsd: number | null;
  _count: { users: number; projects: number };
}

interface UserRow {
  id: string;
  email: string;
  name: string | null;
  role: string;
  tenantId: string;
  tenant: { name: string };
}

interface PersonaRow {
  id: string;
  name: string;
  stage: "planning" | "synthesis" | "review" | "delivery";
  description: string;
  defaultTemperature: number;
  defaultTier: "reasoning" | "coding" | "fast";
  customInstructions: string;
  temperature: number | null;
  modelTier: "reasoning" | "coding" | "fast" | null;
  enabled: boolean;
}

export default function AdminPage() {
  const router = useRouter();
  const { toasts, toast, dismiss } = useToast();

  const [user, setUser] = useState<HeaderUser | null>(null);
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [tenants, setTenants] = useState<TenantRow[]>([]);
  const [users, setUsers] = useState<UserRow[]>([]);

  // Vault settings state
  const [selectedProvider, setSelectedProvider] = useState("anthropic");
  const [selectedModel, setSelectedModel] = useState("claude-sonnet-4-5-20250929");
  const [anthropicApiKey, setAnthropicApiKey] = useState("");
  const [googleApiKey, setGoogleApiKey] = useState("");
  const [openaiApiKey, setOpenaiApiKey] = useState("");
  const [githubToken, setGithubToken] = useState("");
  const [defaultRunBudgetUsd, setDefaultRunBudgetUsd] = useState("5.00");
  const [sandboxEnabled, setSandboxEnabled] = useState(false);
  const [orgPlaybook, setOrgPlaybook] = useState("");
  const [keysEncrypted, setKeysEncrypted] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);

  // Persona tuning state
  const [personas, setPersonas] = useState<PersonaRow[]>([]);
  const [selectedPersonaId, setSelectedPersonaId] = useState<string>("developer_agent");
  const [savingPersona, setSavingPersona] = useState(false);

  // New tenant / user state
  const [newTenantName, setNewTenantName] = useState("");
  const [newTenantBudget, setNewTenantBudget] = useState("250");
  const [newUserEmail, setNewUserEmail] = useState("");
  const [newUserPassword, setNewUserPassword] = useState("");
  const [newUserRole, setNewUserRole] = useState("developer");
  const [newUserTenant, setNewUserTenant] = useState("acme-corp");

  const loadAll = async () => {
    const [settingsRes, statsRes, tenantsRes, usersRes, personasRes] = await Promise.all([
      fetch("/api/admin/settings"),
      fetch("/api/admin/stats"),
      fetch("/api/admin/tenants"),
      fetch("/api/admin/users"),
      fetch("/api/admin/personas"),
    ]);
    if (settingsRes.ok) {
      const s = await settingsRes.json();
      setSelectedProvider(s.selectedProvider || "anthropic");
      setSelectedModel(s.selectedModel || "claude-sonnet-4-5-20250929");
      setAnthropicApiKey(s.anthropicApiKey || "");
      setGoogleApiKey(s.googleApiKey || "");
      setOpenaiApiKey(s.openaiApiKey || "");
      setGithubToken(s.githubToken || "");
      setDefaultRunBudgetUsd(String(s.defaultRunBudgetUsd ?? 5));
      setSandboxEnabled(Boolean(s.sandboxEnabled));
      setOrgPlaybook(s.orgPlaybook || "");
      setKeysEncrypted(Boolean(s.keysEncrypted));
    }
    if (statsRes.ok) setStats(await statsRes.json());
    if (tenantsRes.ok) {
      const t = (await tenantsRes.json()) as TenantRow[];
      setTenants(t);
      if (t[0]) setNewUserTenant(t[0].id);
    }
    if (usersRes.ok) setUsers(await usersRes.json());
    if (personasRes.ok) setPersonas(await personasRes.json());
  };

  useEffect(() => {
    (async () => {
      const meRes = await fetch("/api/auth/me");
      const meData = await meRes.json();
      if (!meData.authenticated || meData.user?.role !== "admin") {
        router.replace("/dashboard");
        return;
      }
      setUser(meData.user);
      await loadAll();
    })();
  }, [router]);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          selectedProvider,
          selectedModel,
          anthropicApiKey,
          googleApiKey,
          openaiApiKey,
          githubToken,
          defaultRunBudgetUsd: Number(defaultRunBudgetUsd) || 0,
          sandboxEnabled,
          orgPlaybook,
        }),
      });
      if (res.ok) {
        toast("Encrypted vault settings saved to PostgreSQL.", "success");
        await loadAll();
      } else {
        const d = await res.json().catch(() => ({}));
        toast(d.error || "Failed to save settings.", "error");
      }
    } finally {
      setSavingSettings(false);
    }
  };

  const handleCreateTenant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTenantName.trim()) return;
    const res = await fetch("/api/admin/tenants", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: newTenantName.trim(),
        monthlyBudgetUsd: newTenantBudget ? Number(newTenantBudget) : null,
      }),
    });
    if (res.ok) {
      toast("Tenant created.", "success");
      setNewTenantName("");
      await loadAll();
    } else {
      toast("Failed to create tenant.", "error");
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUserEmail.trim()) return;
    const res = await fetch("/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: newUserEmail.trim(),
        password: newUserPassword || undefined,
        role: newUserRole,
        tenantId: newUserTenant,
      }),
    });
    const d = await res.json().catch(() => ({}));
    if (res.ok) {
      toast("User provisioned.", "success");
      setNewUserEmail("");
      setNewUserPassword("");
      await loadAll();
    } else {
      toast(d.error || "Failed to create user.", "error");
    }
  };

  const handleRoleChange = async (userId: string, role: string) => {
    const res = await fetch("/api/admin/users", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: userId, role }),
    });
    if (res.ok) {
      toast("Updated user role.", "success");
      await loadAll();
    }
  };

  const activePersona = personas.find((p) => p.id === selectedPersonaId) || personas[0] || null;

  const updateLocalPersona = (patch: Partial<PersonaRow>) => {
    if (!activePersona) return;
    setPersonas((prev) =>
      prev.map((p) => (p.id === activePersona.id ? { ...p, ...patch } : p))
    );
  };

  const handleSavePersona = async () => {
    if (!activePersona) return;
    setSavingPersona(true);
    try {
      const res = await fetch("/api/admin/personas", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          personaId: activePersona.id,
          customInstructions: activePersona.customInstructions,
          temperature: activePersona.temperature,
          modelTier: activePersona.modelTier,
          enabled: activePersona.enabled,
        }),
      });
      if (res.ok) {
        toast(`Saved "${activePersona.name}" persona override.`, "success");
      } else {
        const d = await res.json().catch(() => ({}));
        toast(d.error || "Failed to save persona override.", "error");
      }
    } finally {
      setSavingPersona(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F5F5F7] text-[#1D1D1F]">
      <AppHeader user={user} activePage="admin" />
      <ToastStack toasts={toasts} onDismiss={dismiss} />

      <main className="max-w-7xl mx-auto px-5 sm:px-6 py-8 space-y-6">
        <div>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-[-0.03em]">
            Admin &amp; Enterprise Governance
          </h1>
          <p className="text-sm text-[#6E6E73] mt-0.5">
            AES-256-GCM encrypted provider vault, Vercel Sandbox verification, multi-tenant budgets, and RBAC.
          </p>
        </div>

        {/* Stats */}
        {stats && (
          <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            {[
              { label: "Total Projects", value: String(stats.projectCount) },
              { label: "Workflow Runs", value: String(stats.runsCount) },
              { label: "Total Tokens", value: stats.totalTokens.toLocaleString() },
              { label: "Total Spend", value: `$${stats.totalCostUSD.toFixed(4)}` },
            ].map((card) => (
              <div
                key={card.label}
                className="bg-white border border-black/[0.06] rounded-3xl p-5 shadow-[0_2px_12px_rgba(0,0,0,0.03)]"
              >
                <div className="text-xs text-[#86868B] font-medium">{card.label}</div>
                <div className="text-2xl font-semibold mt-1 tracking-[-0.02em]">{card.value}</div>
              </div>
            ))}
          </section>
        )}

        {/* Encrypted Vault Settings */}
        <form
          onSubmit={handleSaveSettings}
          className="bg-white border border-black/[0.06] rounded-3xl p-6 shadow-[0_2px_16px_rgba(0,0,0,0.04)] space-y-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold">LLM Provider Vault &amp; Verification</h2>
              <p className="text-xs text-[#6E6E73]">
                Stored in PostgreSQL with AES-256-GCM encryption ({keysEncrypted ? "Active" : "Plaintext"}).
              </p>
            </div>
            <span className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200/80">
              AES-256-GCM Vault
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#6E6E73] mb-1">Primary Provider</label>
              <select
                value={selectedProvider}
                onChange={(e) => {
                  const p = e.target.value;
                  setSelectedProvider(p);
                  if (p === "anthropic") setSelectedModel("claude-sonnet-4-5-20250929");
                  else if (p === "google") setSelectedModel("gemini-2.5-pro");
                  else setSelectedModel("gpt-4o");
                }}
                className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3.5 py-2.5 text-sm"
              >
                <option value="anthropic">Anthropic Claude</option>
                <option value="google">Google Gemini</option>
                <option value="openai">OpenAI GPT</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-[#6E6E73] mb-1">Primary Model</label>
              <input
                type="text"
                value={selectedModel}
                onChange={(e) => setSelectedModel(e.target.value)}
                className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3.5 py-2.5 text-sm font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#6E6E73] mb-1">
                Default Run Budget Cap (USD)
              </label>
              <input
                type="number"
                step="0.50"
                min="0"
                value={defaultRunBudgetUsd}
                onChange={(e) => setDefaultRunBudgetUsd(e.target.value)}
                className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3.5 py-2.5 text-sm"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#6E6E73] mb-1">Anthropic API Key</label>
              <input
                type="password"
                value={anthropicApiKey}
                onChange={(e) => setAnthropicApiKey(e.target.value)}
                placeholder="sk-ant-..."
                className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3.5 py-2.5 text-xs font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#6E6E73] mb-1">Google Gemini API Key</label>
              <input
                type="password"
                value={googleApiKey}
                onChange={(e) => setGoogleApiKey(e.target.value)}
                placeholder="AIza..."
                className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3.5 py-2.5 text-xs font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#6E6E73] mb-1">OpenAI API Key</label>
              <input
                type="password"
                value={openaiApiKey}
                onChange={(e) => setOpenaiApiKey(e.target.value)}
                placeholder="sk-..."
                className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3.5 py-2.5 text-xs font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#6E6E73] mb-1">
                GitHub PAT (Repo &amp; PR Delivery)
              </label>
              <input
                type="password"
                value={githubToken}
                onChange={(e) => setGithubToken(e.target.value)}
                placeholder="ghp_... or github_pat_..."
                className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3.5 py-2.5 text-xs font-mono"
              />
            </div>
          </div>

          <label className="flex items-center gap-3 p-4 rounded-2xl bg-[#FAFAFC] border border-black/[0.06] cursor-pointer">
            <input
              type="checkbox"
              checked={sandboxEnabled}
              onChange={(e) => setSandboxEnabled(e.target.checked)}
              className="w-4 h-4"
            />
            <div>
              <div className="text-xs font-semibold text-[#1D1D1F]">
                Enable Vercel Sandbox Live Build &amp; Test Verification (@vercel/sandbox)
              </div>
              <div className="text-[11px] text-[#6E6E73]">
                Spins up an isolated Firecracker microVM during QA verification to compile and execute
                generated tests automatically.
              </div>
            </div>
          </label>

          <div>
            <label className="block text-xs font-medium text-[#6E6E73] mb-1">
              Organization Engineering Playbook (Injected into All Personas)
            </label>
            <textarea
              rows={3}
              value={orgPlaybook}
              onChange={(e) => setOrgPlaybook(e.target.value)}
              placeholder="e.g. Always use OpenTelemetry tracing, prefer Zod for TS validation, log JSON with trace_id, forbid raw SQL string concatenation, use Terraform AWS provider ~> 5.0..."
              className="w-full bg-[#FAFAFC] border border-[#D2D2D7] rounded-2xl px-3.5 py-2.5 text-xs focus:outline-none focus:bg-white focus:border-[#0071E3]"
            />
          </div>

          <button
            type="submit"
            disabled={savingSettings}
            className="px-6 py-2.5 rounded-full bg-[#0071E3] hover:bg-[#0077ED] text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
          >
            {savingSettings ? "Encrypting & Saving…" : "Save Vault & Playbook Settings"}
          </button>
        </form>

        {/* Per-Persona Specialist Tuning */}
        {personas.length > 0 && activePersona && (
          <section className="bg-white border border-black/[0.06] rounded-3xl p-6 shadow-[0_2px_16px_rgba(0,0,0,0.04)] space-y-5">
            <div>
              <h2 className="text-base font-semibold">
                Agent Personas &amp; Specialist Tuning ({personas.length} Agents)
              </h2>
              <p className="text-xs text-[#6E6E73] mt-0.5">
                Customize temperature, model tier, enablement, and domain instructions for each individual agent.
              </p>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              <div className="lg:col-span-5 space-y-1.5 max-h-96 overflow-y-auto custom-scrollbar pr-1">
                {personas.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setSelectedPersonaId(p.id)}
                    className={`w-full text-left px-3.5 py-2.5 rounded-2xl border transition-colors cursor-pointer flex items-center justify-between gap-2 ${
                      p.id === activePersona.id
                        ? "bg-[#1D1D1F] text-white border-[#1D1D1F]"
                        : "bg-[#FAFAFC] text-[#1D1D1F] border-black/[0.05] hover:bg-[#F0F0F4]"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold truncate">{p.name}</div>
                      <div className={`text-[10px] truncate ${p.id === activePersona.id ? "text-white/70" : "text-[#6E6E73]"}`}>
                        {p.stage} • {p.modelTier || p.defaultTier}
                        {!p.enabled ? " • disabled" : ""}
                      </div>
                    </div>
                    {p.customInstructions && (
                      <span className="px-2 py-0.5 rounded-full text-[9px] font-semibold bg-[#0071E3] text-white shrink-0">
                        Custom
                      </span>
                    )}
                  </button>
                ))}
              </div>

              <div className="lg:col-span-7 rounded-2xl bg-[#FAFAFC] border border-black/[0.06] p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold text-[#1D1D1F]">{activePersona.name}</div>
                    <div className="text-xs text-[#6E6E73]">{activePersona.description}</div>
                  </div>
                  <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
                    <input
                      type="checkbox"
                      checked={activePersona.enabled}
                      onChange={(e) => updateLocalPersona({ enabled: e.target.checked })}
                    />
                    Enabled
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-medium text-[#6E6E73] mb-1">
                      Model Tier (Default: {activePersona.defaultTier})
                    </label>
                    <select
                      value={activePersona.modelTier || ""}
                      onChange={(e) =>
                        updateLocalPersona({
                          modelTier: (e.target.value || null) as PersonaRow["modelTier"],
                        })
                      }
                      className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3 py-2 text-xs"
                    >
                      <option value="">Default ({activePersona.defaultTier})</option>
                      <option value="reasoning">reasoning (Primary)</option>
                      <option value="coding">coding (Primary)</option>
                      <option value="fast">fast (Low-Cost)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-[#6E6E73] mb-1">
                      Temperature (Default: {activePersona.defaultTemperature})
                    </label>
                    <input
                      type="number"
                      step="0.05"
                      min="0"
                      max="1"
                      placeholder={String(activePersona.defaultTemperature)}
                      value={activePersona.temperature ?? ""}
                      onChange={(e) =>
                        updateLocalPersona({
                          temperature: e.target.value === "" ? null : Number(e.target.value),
                        })
                      }
                      className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3 py-2 text-xs"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-[#6E6E73] mb-1">
                    Custom Persona Instructions (Appended to System Prompt)
                  </label>
                  <textarea
                    rows={4}
                    value={activePersona.customInstructions}
                    onChange={(e) => updateLocalPersona({ customInstructions: e.target.value })}
                    placeholder={`Add team-specific rules for ${activePersona.name}...`}
                    className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3 py-2 text-xs focus:outline-none focus:border-[#0071E3]"
                  />
                </div>

                <button
                  type="button"
                  disabled={savingPersona}
                  onClick={handleSavePersona}
                  className="px-5 py-2 rounded-full bg-[#1D1D1F] hover:bg-black text-white text-xs font-medium disabled:opacity-50 cursor-pointer"
                >
                  {savingPersona ? "Saving Persona…" : `Save ${activePersona.name} Settings`}
                </button>
              </div>
            </div>
          </section>
        )}

        {/* Tenants & Users */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <section className="bg-white border border-black/[0.06] rounded-3xl p-6 shadow-[0_2px_16px_rgba(0,0,0,0.04)] space-y-4">
            <h2 className="text-base font-semibold">Tenants &amp; Monthly USD Budgets</h2>
            <form onSubmit={handleCreateTenant} className="flex gap-2">
              <input
                type="text"
                value={newTenantName}
                onChange={(e) => setNewTenantName(e.target.value)}
                placeholder="Company name"
                className="flex-1 bg-[#FAFAFC] border border-[#D2D2D7] rounded-xl px-3 py-2 text-xs"
              />
              <input
                type="number"
                value={newTenantBudget}
                onChange={(e) => setNewTenantBudget(e.target.value)}
                placeholder="USD/mo"
                className="w-24 bg-[#FAFAFC] border border-[#D2D2D7] rounded-xl px-3 py-2 text-xs"
              />
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-[#1D1D1F] text-white text-xs font-medium cursor-pointer"
              >
                Add
              </button>
            </form>
            <div className="space-y-2">
              {tenants.map((t) => (
                <div
                  key={t.id}
                  className="flex items-center justify-between px-3.5 py-2.5 rounded-2xl bg-[#FAFAFC] border border-black/[0.05] text-xs"
                >
                  <div>
                    <div className="font-semibold text-[#1D1D1F]">{t.name}</div>
                    <div className="text-[11px] text-[#6E6E73]">
                      {t._count.users} users • {t._count.projects} projects
                    </div>
                  </div>
                  <div className="font-mono text-xs text-[#1D1D1F]">
                    {t.monthlyBudgetUsd ? `$${t.monthlyBudgetUsd}/mo` : "Unlimited"}
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section className="bg-white border border-black/[0.06] rounded-3xl p-6 shadow-[0_2px_16px_rgba(0,0,0,0.04)] space-y-4">
            <h2 className="text-base font-semibold">Team &amp; RBAC Users</h2>
            <form onSubmit={handleCreateUser} className="grid grid-cols-2 gap-2">
              <input
                type="email"
                value={newUserEmail}
                onChange={(e) => setNewUserEmail(e.target.value)}
                placeholder="user@company.com"
                className="bg-[#FAFAFC] border border-[#D2D2D7] rounded-xl px-3 py-2 text-xs"
                required
              />
              <input
                type="password"
                value={newUserPassword}
                onChange={(e) => setNewUserPassword(e.target.value)}
                placeholder="Initial password (8+ chars)"
                className="bg-[#FAFAFC] border border-[#D2D2D7] rounded-xl px-3 py-2 text-xs"
              />
              <select
                value={newUserRole}
                onChange={(e) => setNewUserRole(e.target.value)}
                className="bg-[#FAFAFC] border border-[#D2D2D7] rounded-xl px-3 py-2 text-xs"
              >
                <option value="admin">admin</option>
                <option value="developer">developer</option>
                <option value="user">user</option>
                <option value="viewer">viewer</option>
              </select>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-[#1D1D1F] text-white text-xs font-medium cursor-pointer"
              >
                Provision User
              </button>
            </form>
            <div className="space-y-2 max-h-72 overflow-y-auto custom-scrollbar">
              {users.map((u) => (
                <div
                  key={u.id}
                  className="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-2xl bg-[#FAFAFC] border border-black/[0.05] text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-[#1D1D1F] truncate">{u.email}</div>
                    <div className="text-[11px] text-[#6E6E73]">{u.tenant.name}</div>
                  </div>
                  <select
                    value={u.role}
                    onChange={(e) => handleRoleChange(u.id, e.target.value)}
                    className="bg-white border border-[#D2D2D7] rounded-lg px-2 py-1 text-xs"
                  >
                    <option value="admin">admin</option>
                    <option value="developer">developer</option>
                    <option value="user">user</option>
                    <option value="viewer">viewer</option>
                  </select>
                </div>
              ))}
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
