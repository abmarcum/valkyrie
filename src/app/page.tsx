import Link from "next/link";

export default function HomePage() {
  return (
    <div className="min-h-screen bg-[#F5F5F7] text-[#1D1D1F] flex flex-col">
      <header className="bg-white/85 backdrop-blur-xl border-b border-black/[0.06] sticky top-0 z-20">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/valkyrie-logo.jpg"
              alt="Valkyrie"
              className="w-8 h-8 rounded-xl object-cover shadow-xs ring-1 ring-black/[0.08]"
            />
            <span className="font-semibold text-lg tracking-[-0.02em]">Valkyrie</span>
          </div>
          <div className="flex items-center gap-3">
            <Link
              href="/login"
              className="px-4 py-2 rounded-full text-xs font-medium text-[#1D1D1F] hover:bg-black/[0.05] transition-colors"
            >
              Sign In
            </Link>
            <Link
              href="/dashboard"
              className="px-4 py-2 rounded-full text-xs font-medium bg-[#0071E3] hover:bg-[#0077ED] text-white transition-colors"
            >
              Open Studio
            </Link>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-6xl mx-auto px-6 py-16 sm:py-24 flex flex-col items-center text-center">
        <span className="px-3.5 py-1 rounded-full text-xs font-medium bg-white border border-black/[0.08] text-[#6E6E73] shadow-xs">
          100% Vercel-Native • Workflow SDK • Fluid Compute • Optional Firecracker Sandbox
        </span>

        <h1 className="mt-6 text-4xl sm:text-6xl font-semibold tracking-[-0.04em] text-[#1D1D1F] max-w-4xl leading-[1.08]">
          Enterprise applications from a single prompt or full architecture spec.
        </h1>

        <p className="mt-6 text-base sm:text-lg text-[#6E6E73] max-w-2xl leading-relaxed">
          Valkyrie plans PRDs, system contracts, and database schemas, pauses for human-in-the-loop
          approval, synthesizes multi-language code in dependency-ordered DAG waves, audits for OWASP
          risks, and delivers complete IaC + GitHub Pull Requests.
        </p>

        <div className="mt-9 flex flex-wrap items-center justify-center gap-3">
          <Link
            href="/dashboard"
            className="px-7 py-3.5 rounded-full bg-[#0071E3] hover:bg-[#0077ED] text-white text-sm font-medium shadow-sm transition-all"
          >
            Launch Application Studio
          </Link>
          <Link
            href="/login"
            className="px-7 py-3.5 rounded-full bg-white hover:bg-[#FAFAFC] border border-black/[0.08] text-[#1D1D1F] text-sm font-medium transition-all"
          >
            Sign In / Quick Start
          </Link>
        </div>

        <div className="mt-20 grid grid-cols-1 md:grid-cols-3 gap-5 w-full text-left">
          <div className="bg-white rounded-3xl p-6 border border-black/[0.06] shadow-[0_2px_16px_rgba(0,0,0,0.04)]">
            <h2 className="text-base font-semibold tracking-[-0.02em]">
              One-Shot or Enterprise Architecture
            </h2>
            <p className="mt-2 text-sm text-[#6E6E73] leading-relaxed">
              Start from a plain-English prompt, load an Enterprise Blueprint, or upload PDF, OpenAPI,
              Mermaid, and compliance specs with bounded contexts and SLA targets.
            </p>
          </div>
          <div className="bg-white rounded-3xl p-6 border border-black/[0.06] shadow-[0_2px_16px_rgba(0,0,0,0.04)]">
            <h2 className="text-base font-semibold tracking-[-0.02em]">
              Contract-First Durable Workflows
            </h2>
            <p className="mt-2 text-sm text-[#6E6E73] leading-relaxed">
              Powered by Vercel Workflow SDK: pause cost-free at spec review, generate TypeScript, Go,
              Python, Java, C#, or C++ wave by wave, and iterate surgically with full diff history.
            </p>
          </div>
          <div className="bg-white rounded-3xl p-6 border border-black/[0.06] shadow-[0_2px_16px_rgba(0,0,0,0.04)]">
            <h2 className="text-base font-semibold tracking-[-0.02em]">
              OWASP Audited &amp; PR Ready
            </h2>
            <p className="mt-2 text-sm text-[#6E6E73] leading-relaxed">
              Deterministic OWASP static scanning, optional Vercel Sandbox build/test verification,
              Docker/K8s/Terraform IaC, one-click ZIP export, and pure-API GitHub Pull Requests.
            </p>
          </div>
        </div>
      </main>
    </div>
  );
}
