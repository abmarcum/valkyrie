"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AppHeader, type HeaderUser } from "@/components/AppHeader";
import { ToastStack, useToast } from "@/components/AppleFeedback";

interface BenchSide {
  projectId: string;
  status: string;
  fileCount: number;
  totalTokens: number;
  costUSD: number;
  securityStatus: string;
  highFindings: number;
  qualityStatus: string;
  prdCoveragePct: number;
  buildStatus: string;
  testStatus: string;
}

interface BenchmarkItem {
  id: string;
  name: string;
  language: string;
  prompt: string;
  modelALabel: string;
  modelBLabel: string;
  createdAt: string;
  resultA: BenchSide | null;
  resultB: BenchSide | null;
}

export default function BenchmarksPage() {
  const router = useRouter();
  const { toasts, toast, dismiss } = useToast();

  const [user, setUser] = useState<HeaderUser | null>(null);
  const [benchmarks, setBenchmarks] = useState<BenchmarkItem[]>([]);
  const [loading, setLoading] = useState(true);

  const [name, setName] = useState("Ledger API Showdown");
  const [language, setLanguage] = useState("typescript");
  const [prompt, setPrompt] = useState(
    "Build a multi-tenant invoicing REST API with JWT RBAC, Zod validation, idempotency keys, PostgreSQL repository, and Vitest unit tests."
  );
  const [providerA, setProviderA] = useState<"anthropic" | "google" | "openai">("anthropic");
  const [modelA, setModelA] = useState("claude-sonnet-4-5-20250929");
  const [providerB, setProviderB] = useState<"anthropic" | "google" | "openai">("google");
  const [modelB, setModelB] = useState("gemini-2.5-pro");
  const [budgetUsd, setBudgetUsd] = useState("3.00");
  const [submitting, setSubmitting] = useState(false);

  const loadBenchmarks = async () => {
    const res = await fetch("/api/benchmarks");
    if (res.ok) setBenchmarks(await res.json());
  };

  useEffect(() => {
    (async () => {
      const meRes = await fetch("/api/auth/me");
      const me = await meRes.json();
      if (!me.authenticated) {
        router.replace("/login");
        return;
      }
      setUser(me.user);
      await loadBenchmarks();
      setLoading(false);
    })();
  }, [router]);

  // Auto-refresh while any benchmark arm is still running
  const anyRunning = benchmarks.some(
    (b) =>
      (b.resultA && !["ACTIVE", "FAILED", "CANCELLED", "BUDGET_EXCEEDED"].includes(b.resultA.status)) ||
      (b.resultB && !["ACTIVE", "FAILED", "CANCELLED", "BUDGET_EXCEEDED"].includes(b.resultB.status))
  );
  useEffect(() => {
    if (!anyRunning) return;
    const t = setInterval(() => {
      if (!document.hidden) void loadBenchmarks();
    }, 4000);
    return () => clearInterval(t);
  }, [anyRunning]);

  const handleStart = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await fetch("/api/benchmarks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          language,
          prompt,
          projectScope: "small",
          modelA: { provider: providerA, model: modelA },
          modelB: { provider: providerB, model: modelB },
          budgetUsd: Number(budgetUsd) || 3,
        }),
      });
      const data = await res.json();
      if (res.ok) {
        toast("Launched parallel A/B model benchmark!", "success");
        await loadBenchmarks();
      } else {
        toast(data.error || "Failed to launch benchmark.", "error");
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[#F5F5F7] flex items-center justify-center text-sm text-[#6E6E73]">
        Loading Benchmark Arena…
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F5F5F7] text-[#1D1D1F]">
      <AppHeader user={user} activePage="benchmarks" />
      <ToastStack toasts={toasts} onDismiss={dismiss} />

      <main className="max-w-7xl mx-auto px-5 sm:px-6 py-8 space-y-8">
        <div>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-[-0.03em]">
            Model A/B Benchmarking Arena
          </h1>
          <p className="text-sm text-[#6E6E73] mt-0.5">
            Run identical prompts across two LLM providers/models in parallel and compare OWASP
            security, Quality Gates, PRD traceability, tokens, and USD cost side-by-side.
          </p>
        </div>

        <form
          onSubmit={handleStart}
          className="bg-white border border-black/[0.06] rounded-3xl p-6 shadow-[0_2px_16px_rgba(0,0,0,0.04)] space-y-4"
        >
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Benchmark name"
              className="bg-white border border-[#D2D2D7] rounded-xl px-3.5 py-2.5 text-sm"
              required
            />
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              className="bg-white border border-[#D2D2D7] rounded-xl px-3.5 py-2.5 text-sm"
            >
              <option value="typescript">TypeScript</option>
              <option value="go">Go</option>
              <option value="python">Python</option>
              <option value="java">Java</option>
              <option value="csharp">C#</option>
              <option value="cpp">C++</option>
            </select>
            <input
              type="number"
              step="0.50"
              min="0.50"
              value={budgetUsd}
              onChange={(e) => setBudgetUsd(e.target.value)}
              placeholder="Budget per arm ($)"
              className="bg-white border border-[#D2D2D7] rounded-xl px-3.5 py-2.5 text-sm"
            />
          </div>

          <textarea
            rows={3}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            className="w-full bg-white border border-[#D2D2D7] rounded-2xl px-3.5 py-2.5 text-sm"
            required
          />

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="p-4 rounded-2xl bg-[#FAFAFC] border border-black/[0.06] space-y-2">
              <div className="text-xs font-semibold uppercase tracking-wider text-[#0071E3]">
                Model A
              </div>
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={providerA}
                  onChange={(e) => {
                    const p = e.target.value as "anthropic" | "google" | "openai";
                    setProviderA(p);
                    setModelA(p === "anthropic" ? "claude-sonnet-4-5-20250929" : p === "google" ? "gemini-2.5-pro" : "gpt-4o");
                  }}
                  className="bg-white border border-[#D2D2D7] rounded-xl px-3 py-2 text-xs"
                >
                  <option value="anthropic">Anthropic</option>
                  <option value="google">Google</option>
                  <option value="openai">OpenAI</option>
                </select>
                <input
                  type="text"
                  value={modelA}
                  onChange={(e) => setModelA(e.target.value)}
                  className="bg-white border border-[#D2D2D7] rounded-xl px-3 py-2 text-xs font-mono"
                />
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-[#FAFAFC] border border-black/[0.06] space-y-2">
              <div className="text-xs font-semibold uppercase tracking-wider text-purple-700">
                Model B
              </div>
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={providerB}
                  onChange={(e) => {
                    const p = e.target.value as "anthropic" | "google" | "openai";
                    setProviderB(p);
                    setModelB(p === "anthropic" ? "claude-sonnet-4-5-20250929" : p === "google" ? "gemini-2.5-pro" : "gpt-4o");
                  }}
                  className="bg-white border border-[#D2D2D7] rounded-xl px-3 py-2 text-xs"
                >
                  <option value="anthropic">Anthropic</option>
                  <option value="google">Google</option>
                  <option value="openai">OpenAI</option>
                </select>
                <input
                  type="text"
                  value={modelB}
                  onChange={(e) => setModelB(e.target.value)}
                  className="bg-white border border-[#D2D2D7] rounded-xl px-3 py-2 text-xs font-mono"
                />
              </div>
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting || user?.role === "viewer"}
            className="px-6 py-3 rounded-full bg-[#0071E3] hover:bg-[#0077ED] text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
          >
            {submitting ? "Launching A/B Workflows…" : "Launch Side-by-Side A/B Benchmark"}
          </button>
        </form>

        {/* Results */}
        <section className="space-y-4">
          {benchmarks.map((b) => (
            <div
              key={b.id}
              className="bg-white border border-black/[0.06] rounded-3xl p-6 shadow-[0_2px_16px_rgba(0,0,0,0.04)] space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold">{b.name}</h2>
                  <p className="text-xs text-[#6E6E73]">
                    {b.language} • {new Date(b.createdAt).toLocaleString()}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {[
                  { label: `Model A — ${b.modelALabel}`, side: b.resultA },
                  { label: `Model B — ${b.modelBLabel}`, side: b.resultB },
                ].map(({ label, side }) => (
                  <div
                    key={label}
                    className="rounded-2xl bg-[#FAFAFC] border border-black/[0.06] p-4 space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-[#1D1D1F]">{label}</span>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase bg-white border border-black/[0.08]">
                        {side?.status || "UNKNOWN"}
                      </span>
                    </div>
                    {side && (
                      <>
                        <div className="grid grid-cols-3 gap-2 text-xs">
                          <div className="bg-white rounded-xl p-2.5 border border-black/[0.05]">
                            <div className="text-[10px] text-[#86868B]">Cost / Tokens</div>
                            <div className="font-mono font-semibold mt-0.5">
                              ${side.costUSD.toFixed(4)}
                            </div>
                            <div className="text-[10px] text-[#6E6E73]">
                              {side.totalTokens.toLocaleString()} tok
                            </div>
                          </div>
                          <div className="bg-white rounded-xl p-2.5 border border-black/[0.05]">
                            <div className="text-[10px] text-[#86868B]">OWASP / Quality</div>
                            <div className="font-semibold uppercase mt-0.5">
                              {side.securityStatus} / {side.qualityStatus}
                            </div>
                            <div className="text-[10px] text-[#6E6E73]">
                              {side.highFindings} high
                            </div>
                          </div>
                          <div className="bg-white rounded-xl p-2.5 border border-black/[0.05]">
                            <div className="text-[10px] text-[#86868B]">PRD / Files</div>
                            <div className="font-semibold mt-0.5">{side.prdCoveragePct}%</div>
                            <div className="text-[10px] text-[#6E6E73]">
                              {side.fileCount} files
                            </div>
                          </div>
                        </div>
                        <Link
                          href={`/project/${side.projectId}`}
                          className="inline-block text-xs font-medium text-[#0071E3] hover:underline"
                        >
                          Inspect Workspace →
                        </Link>
                      </>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </section>
      </main>
    </div>
  );
}
