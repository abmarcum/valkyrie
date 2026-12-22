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
  modelOverride: string;
  enabled: boolean;
}

interface KnowledgeDocRow {
  id: string;
  title: string;
  category: string;
  tags: string;
  content: string;
  updatedAt: string;
}

interface ApiTokenRow {
  id: string;
  name: string;
  prefix: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  user: { email: string; role: string };
}

interface AuditLogRow {
  id: string;
  actorEmail: string;
  action: string;
  resourceType: string;
  resourceId: string;
  ipAddress: string;
  createdAt: string;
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
  const [selectedModel, setSelectedModel] = useState("claude-sonnet-5-6");
  const [reasoningModel, setReasoningModel] = useState("");
  const [fastModel, setFastModel] = useState("");
  const [anthropicApiKey, setAnthropicApiKey] = useState("");
  const [googleApiKey, setGoogleApiKey] = useState("");
  const [openaiApiKey, setOpenaiApiKey] = useState("");
  const [githubToken, setGithubToken] = useState("");
  const [githubWebhookSecret, setGithubWebhookSecret] = useState("");
  const [vercelDeployToken, setVercelDeployToken] = useState("");
  const [vercelTeamId, setVercelTeamId] = useState("");
  const [defaultRunBudgetUsd, setDefaultRunBudgetUsd] = useState("5.00");
  const [sandboxEnabled, setSandboxEnabled] = useState(false);
  const [requireTwoPersonPr, setRequireTwoPersonPr] = useState(true);
  const [orgPlaybook, setOrgPlaybook] = useState("");
  const [keysEncrypted, setKeysEncrypted] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);

  // Knowledge Base, API Tokens & Audit Log state
  const [knowledgeDocs, setKnowledgeDocs] = useState<KnowledgeDocRow[]>([]);
  const [kbTitle, setKbTitle] = useState("");
  const [kbCategory, setKbCategory] = useState("template");
  const [kbTags, setKbTags] = useState("");
  const [kbContent, setKbContent] = useState("");

  const [apiTokens, setApiTokens] = useState<ApiTokenRow[]>([]);
  const [tokenName, setTokenName] = useState("");
  const [createdTokenPlain, setCreatedTokenPlain] = useState("");

  const [auditLogs, setAuditLogs] = useState<AuditLogRow[]>([]);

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
    const [settingsRes, statsRes, tenantsRes, usersRes, personasRes, kbRes, tokensRes, auditRes] =
      await Promise.all([
        fetch("/api/admin/settings"),
        fetch("/api/admin/stats"),
        fetch("/api/admin/tenants"),
        fetch("/api/admin/users"),
        fetch("/api/admin/personas"),
        fetch("/api/admin/knowledge"),
        fetch("/api/admin/tokens"),
        fetch("/api/admin/audit"),
      ]);
    if (settingsRes.ok) {
      const s = await settingsRes.json();
      setSelectedProvider(s.selectedProvider || "anthropic");
      setSelectedModel(s.selectedModel || "claude-sonnet-5-6");
      setReasoningModel(s.reasoningModel || "");
      setFastModel(s.fastModel || "");
      setAnthropicApiKey(s.anthropicApiKey || "");
      setGoogleApiKey(s.googleApiKey || "");
      setOpenaiApiKey(s.openaiApiKey || "");
      setGithubToken(s.githubToken || "");
      setGithubWebhookSecret(s.githubWebhookSecret || "");
      setVercelDeployToken(s.vercelDeployToken || "");
      setVercelTeamId(s.vercelTeamId || "");
      setDefaultRunBudgetUsd(String(s.defaultRunBudgetUsd ?? 5));
      setSandboxEnabled(Boolean(s.sandboxEnabled));
      setRequireTwoPersonPr(s.requireTwoPersonPr !== false);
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
    if (kbRes.ok) setKnowledgeDocs(await kbRes.json());
    if (tokensRes.ok) setApiTokens(await tokensRes.json());
    if (auditRes.ok) setAuditLogs(await auditRes.json());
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
          reasoningModel,
          fastModel,
          anthropicApiKey,
          googleApiKey,
          openaiApiKey,
          githubToken,
          githubWebhookSecret,
          vercelDeployToken,
          vercelTeamId,
          defaultRunBudgetUsd: Number(defaultRunBudgetUsd) || 0,
          sandboxEnabled,
          requireTwoPersonPr,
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

  const handleAddKnowledgeDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!kbTitle.trim() || !kbContent.trim()) return;
    const res = await fetch("/api/admin/knowledge", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: kbTitle.trim(),
        category: kbCategory,
        tags: kbTags.trim(),
        content: kbContent.trim(),
      }),
    });
    if (res.ok) {
      toast("Added document to Enterprise Knowledge Base.", "success");
      setKbTitle("");
      setKbTags("");
      setKbContent("");
      await loadAll();
    } else {
      toast("Failed to save Knowledge Base doc.", "error");
    }
  };

  const handleDeleteKnowledgeDoc = async (id: string) => {
    const res = await fetch(`/api/admin/knowledge?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    if (res.ok) {
      toast("Deleted Knowledge Base doc.", "info");
      await loadAll();
    }
  };

  const handleCreateToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tokenName.trim()) return;
    const res = await fetch("/api/admin/tokens", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: tokenName.trim(), expiresInDays: 90 }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.token) {
      setCreatedTokenPlain(data.token);
      setTokenName("");
      toast("API Token created — copy it now, it will not be shown again.", "success");
      await loadAll();
    } else {
      toast(data.error || "Failed to create API token.", "error");
    }
  };

  const handleRevokeToken = async (id: string) => {
    const res = await fetch(`/api/admin/tokens?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    if (res.ok) {
      toast("API token revoked.", "warning");
      await loadAll();
    }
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
          modelOverride: activePersona.modelOverride || "",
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

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#6E6E73] mb-1">Primary Provider</label>
              <select
                value={selectedProvider}
                onChange={(e) => {
                  const p = e.target.value;
                  setSelectedProvider(p);
                  if (p === "anthropic") setSelectedModel("claude-sonnet-5-6");
                  else if (p === "google") setSelectedModel("gemini-4-neon");
                  else setSelectedModel("gpt-6.2-sol");
                  setReasoningModel("");
                  setFastModel("");
                }}
                className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3.5 py-2.5 text-sm"
              >
                <option value="anthropic">Anthropic Claude</option>
                <option value="google">Google Gemini</option>
                <option value="openai">OpenAI GPT</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-[#6E6E73] mb-1">
                Coding Tier (Primary)
              </label>
              <input
                type="text"
                list="valkyrie-model-presets"
                value={selectedModel}
                onChange={(e) => setSelectedModel(e.target.value)}
                className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3.5 py-2.5 text-sm font-mono"
              />
              <datalist id="valkyrie-model-presets">
                {selectedProvider === "anthropic" && (
                  <>
                    <option value="claude-sonnet-5-6" />
                    <option value="claude-opus-5-6" />
                    <option value="claude-haiku-5-5" />
                    <option value="claude-fable-5-2" />
                  </>
                )}
                {selectedProvider === "google" && (
                  <>
                    <option value="gemini-4-neon" />
                    <option value="gemini-4-carbon" />
                    <option value="gemini-helium" />
                    <option value="gemini-3.8-flash" />
                  </>
                )}
                {selectedProvider === "openai" && (
                  <>
                    <option value="gpt-6.2-sol" />
                    <option value="gpt-6.3-astra" />
                    <option value="gpt-6.1-terra" />
                    <option value="gpt-6-luna" />
                  </>
                )}
              </datalist>
            </div>
            <div>
              <label className="block text-xs font-medium text-[#6E6E73] mb-1">
                Reasoning Tier (Architects / Review)
              </label>
              <input
                type="text"
                list="valkyrie-model-presets"
                value={reasoningModel}
                onChange={(e) => setReasoningModel(e.target.value)}
                placeholder={
                  selectedProvider === "anthropic"
                    ? "Auto: claude-opus-5-6"
                    : selectedProvider === "google"
                      ? "Auto: gemini-4-carbon"
                      : "Auto: gpt-6.3-astra"
                }
                className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3.5 py-2.5 text-sm font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#6E6E73] mb-1">
                Fast Tier (Docs / IaC / Audits)
              </label>
              <input
                type="text"
                list="valkyrie-model-presets"
                value={fastModel}
                onChange={(e) => setFastModel(e.target.value)}
                placeholder={
                  selectedProvider === "anthropic"
                    ? "Auto: claude-haiku-5-5"
                    : selectedProvider === "google"
                      ? "Auto: gemini-3.8-flash"
                      : "Auto: gpt-6-luna"
                }
                className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3.5 py-2.5 text-sm font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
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
            <div>
              <label className="block text-xs font-medium text-[#6E6E73] mb-1">
                GitHub Webhook Secret (for /api/webhooks/github Auto-Fix)
              </label>
              <input
                type="password"
                value={githubWebhookSecret}
                onChange={(e) => setGithubWebhookSecret(e.target.value)}
                placeholder="HMAC-SHA256 webhook secret"
                className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3.5 py-2.5 text-xs font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#6E6E73] mb-1">
                Vercel Deploy Token (One-Click Live Previews)
              </label>
              <input
                type="password"
                value={vercelDeployToken}
                onChange={(e) => setVercelDeployToken(e.target.value)}
                placeholder="Vercel API token"
                className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3.5 py-2.5 text-xs font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#6E6E73] mb-1">
                Vercel Team ID (Optional)
              </label>
              <input
                type="text"
                value={vercelTeamId}
                onChange={(e) => setVercelTeamId(e.target.value)}
                placeholder="team_..."
                className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3.5 py-2.5 text-xs font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <label className="flex items-center gap-3 p-4 rounded-2xl bg-[#FAFAFC] border border-black/[0.06] cursor-pointer">
              <input
                type="checkbox"
                checked={sandboxEnabled}
                onChange={(e) => setSandboxEnabled(e.target.checked)}
                className="w-4 h-4"
              />
              <div>
                <div className="text-xs font-semibold text-[#1D1D1F]">
                  Enable Vercel Sandbox Live Verification (@vercel/sandbox)
                </div>
                <div className="text-[11px] text-[#6E6E73]">
                  Runs isolated Firecracker microVM build &amp; test checks automatically.
                </div>
              </div>
            </label>

            <label className="flex items-center gap-3 p-4 rounded-2xl bg-[#FAFAFC] border border-black/[0.06] cursor-pointer">
              <input
                type="checkbox"
                checked={requireTwoPersonPr}
                onChange={(e) => setRequireTwoPersonPr(e.target.checked)}
                className="w-4 h-4"
              />
              <div>
                <div className="text-xs font-semibold text-[#1D1D1F]">
                  Two-Person PR Gate for Regulated Apps (HIPAA / PCI-DSS / FedRAMP)
                </div>
                <div className="text-[11px] text-[#6E6E73]">
                  Requires peer approval before pushing regulated enterprise apps to GitHub PRs.
                </div>
              </div>
            </label>
          </div>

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
                        {p.stage} • {p.modelOverride || p.modelTier || p.defaultTier}
                        {!p.enabled ? " • disabled" : ""}
                      </div>
                    </div>
                    {(p.customInstructions || p.modelOverride) && (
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

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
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
                      <option value="reasoning">reasoning (Opus / Carbon / Astra)</option>
                      <option value="coding">coding (Sonnet / Neon / Sol)</option>
                      <option value="fast">fast (Haiku / Flash / Luna)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-[#6E6E73] mb-1">
                      Exact Model Override (Optional)
                    </label>
                    <input
                      type="text"
                      list="valkyrie-model-presets"
                      placeholder="Inherit tier model"
                      value={activePersona.modelOverride || ""}
                      onChange={(e) => updateLocalPersona({ modelOverride: e.target.value })}
                      className="w-full bg-white border border-[#D2D2D7] rounded-xl px-3 py-2 text-xs font-mono"
                    />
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

        {/* Enterprise Knowledge Base (RAG) & CLI/CI API Tokens */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <section className="bg-white border border-black/[0.06] rounded-3xl p-6 shadow-[0_2px_16px_rgba(0,0,0,0.04)] space-y-4">
            <div>
              <h2 className="text-base font-semibold">
                Enterprise Knowledge Base &amp; Golden Templates ({knowledgeDocs.length})
              </h2>
              <p className="text-xs text-[#6E6E73]">
                Internal SDKs, RFCs, Terraform modules, and Golden Templates auto-retrieved during Planning.
              </p>
            </div>
            <form onSubmit={handleAddKnowledgeDoc} className="space-y-2.5">
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={kbTitle}
                  onChange={(e) => setKbTitle(e.target.value)}
                  placeholder="Title (e.g. Acme Auth SDK)"
                  className="bg-[#FAFAFC] border border-[#D2D2D7] rounded-xl px-3 py-2 text-xs"
                  required
                />
                <select
                  value={kbCategory}
                  onChange={(e) => setKbCategory(e.target.value)}
                  className="bg-[#FAFAFC] border border-[#D2D2D7] rounded-xl px-3 py-2 text-xs"
                >
                  <option value="template">Golden Template</option>
                  <option value="sdk">Internal SDK</option>
                  <option value="rfc">Architecture RFC</option>
                  <option value="compliance">Compliance Policy</option>
                  <option value="terraform">Terraform Module</option>
                </select>
              </div>
              <input
                type="text"
                value={kbTags}
                onChange={(e) => setKbTags(e.target.value)}
                placeholder="Tags (comma-separated: go, auth, postgres, soc2)"
                className="w-full bg-[#FAFAFC] border border-[#D2D2D7] rounded-xl px-3 py-2 text-xs"
              />
              <textarea
                rows={3}
                value={kbContent}
                onChange={(e) => setKbContent(e.target.value)}
                placeholder="Paste markdown spec, SDK usage snippet, or golden boilerplate..."
                className="w-full bg-[#FAFAFC] border border-[#D2D2D7] rounded-xl px-3 py-2 text-xs font-mono"
                required
              />
              <button
                type="submit"
                className="px-4 py-2 rounded-full bg-[#1D1D1F] text-white text-xs font-medium cursor-pointer"
              >
                Add to Knowledge Base
              </button>
            </form>
            <div className="space-y-2 max-h-56 overflow-y-auto custom-scrollbar">
              {knowledgeDocs.map((d) => (
                <div
                  key={d.id}
                  className="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-2xl bg-[#FAFAFC] border border-black/[0.05] text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-semibold truncate">{d.title}</div>
                    <div className="text-[10px] text-[#6E6E73]">
                      {d.category} {d.tags ? `• ${d.tags}` : ""}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteKnowledgeDoc(d.id)}
                    className="text-red-600 text-[11px] hover:underline shrink-0 cursor-pointer"
                  >
                    Delete
                  </button>
                </div>
              ))}
            </div>
          </section>

          <section className="bg-white border border-black/[0.06] rounded-3xl p-6 shadow-[0_2px_16px_rgba(0,0,0,0.04)] space-y-4">
            <div>
              <h2 className="text-base font-semibold">CLI &amp; CI API Tokens</h2>
              <p className="text-xs text-[#6E6E73]">
                Issue revocable <code className="font-mono">vk_live_...</code> Bearer tokens for CI pipelines
                and headless automation.
              </p>
            </div>
            <form onSubmit={handleCreateToken} className="flex gap-2">
              <input
                type="text"
                value={tokenName}
                onChange={(e) => setTokenName(e.target.value)}
                placeholder="Token label (e.g. GitHub Actions CI)"
                className="flex-1 bg-[#FAFAFC] border border-[#D2D2D7] rounded-xl px-3 py-2 text-xs"
                required
              />
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-[#0071E3] text-white text-xs font-medium cursor-pointer"
              >
                Generate Token
              </button>
            </form>
            {createdTokenPlain && (
              <div className="p-3 rounded-2xl bg-emerald-50 border border-emerald-200 text-xs space-y-1">
                <div className="font-semibold text-emerald-800">
                  Copy your new token now (shown once):
                </div>
                <code className="block font-mono text-[11px] break-all text-emerald-900">
                  {createdTokenPlain}
                </code>
              </div>
            )}
            <div className="space-y-2 max-h-56 overflow-y-auto custom-scrollbar">
              {apiTokens.map((t) => (
                <div
                  key={t.id}
                  className="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-2xl bg-[#FAFAFC] border border-black/[0.05] text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-semibold truncate">{t.name}</div>
                    <div className="text-[10px] font-mono text-[#6E6E73]">
                      {t.prefix}… • {t.revokedAt ? "REVOKED" : "ACTIVE"}
                    </div>
                  </div>
                  {!t.revokedAt && (
                    <button
                      type="button"
                      onClick={() => handleRevokeToken(t.id)}
                      className="text-red-600 text-[11px] hover:underline shrink-0 cursor-pointer"
                    >
                      Revoke
                    </button>
                  )}
                </div>
              ))}
            </div>
          </section>
        </div>

        {/* Immutable Enterprise Audit Log */}
        <section className="bg-white border border-black/[0.06] rounded-3xl p-6 shadow-[0_2px_16px_rgba(0,0,0,0.04)] space-y-3">
          <h2 className="text-base font-semibold">Immutable Enterprise Audit Log ({auditLogs.length})</h2>
          <div className="overflow-x-auto max-h-72 overflow-y-auto custom-scrollbar">
            <table className="w-full text-left text-xs">
              <thead className="text-[11px] text-[#86868B] uppercase border-b border-black/[0.06]">
                <tr>
                  <th className="py-2 pr-3">Timestamp</th>
                  <th className="py-2 pr-3">Actor</th>
                  <th className="py-2 pr-3">Action</th>
                  <th className="py-2 pr-3">Resource</th>
                  <th className="py-2">IP</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/[0.04] font-mono text-[11px]">
                {auditLogs.map((l) => (
                  <tr key={l.id}>
                    <td className="py-2 pr-3 text-[#6E6E73] whitespace-nowrap">
                      {new Date(l.createdAt).toLocaleString()}
                    </td>
                    <td className="py-2 pr-3 font-sans font-medium">{l.actorEmail}</td>
                    <td className="py-2 pr-3 font-semibold text-[#0071E3]">{l.action}</td>
                    <td className="py-2 pr-3 text-[#6E6E73]">
                      {l.resourceType}:{l.resourceId.slice(0, 18)}
                    </td>
                    <td className="py-2 text-[#86868B]">{l.ipAddress}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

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
