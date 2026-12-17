import React from "react";

export default function Home() {
  return (
    <div className="min-h-screen bg-white text-[#1D1D1F] flex flex-col justify-between font-sans">

      {/* Header */}
      <header className="sticky top-0 z-50 bg-white/80 backdrop-blur-xl border-b border-black/[0.06]">
        <div className="max-w-6xl w-full mx-auto px-6 h-16 flex items-center justify-between">
          <a href="/" className="flex items-center space-x-2.5 hover:opacity-80 transition-opacity">
            <img
              src="/valkyrie-logo.jpg"
              alt="Valkyrie Logo"
              className="w-8 h-8 rounded-xl object-cover shadow-sm ring-1 ring-black/[0.08]"
            />
            <span className="font-semibold text-lg tracking-[-0.02em] text-[#1D1D1F]">
              Valkyrie
            </span>
          </a>
          <a
            href="/login"
            className="px-4 py-1.5 rounded-full bg-[#F5F5F7] hover:bg-[#E8E8ED] text-[#1D1D1F] text-sm font-medium transition-colors"
          >
            Sign In
          </a>
        </div>
      </header>

      {/* Hero Section */}
      <main className="flex-1 max-w-5xl mx-auto px-6 py-20 flex flex-col items-center justify-center text-center space-y-7">

        {/* Eyebrow Badge */}
        <div className="inline-flex items-center space-x-2 px-3.5 py-1 rounded-full bg-[#0071E3]/[0.08] border border-[#0071E3]/15 text-xs text-[#0071E3] font-medium tracking-tight">
          <span>Next-Gen Enterprise App Scaffolder</span>
        </div>

        {/* Hero Title */}
        <h1 className="text-5xl md:text-7xl font-semibold tracking-[-0.035em] max-w-4xl leading-[1.06] text-[#1D1D1F]">
          Orchestrate Agents to Build Production Applications.
        </h1>

        {/* Hero Subtitle */}
        <p className="max-w-2xl text-lg md:text-xl text-[#6E6E73] leading-relaxed font-normal tracking-[-0.01em]">
          Provide your specifications and deployment targets. Valkyrie coordinates product, architecture, security, QA, and SRE agents to design, verify, and deploy complete applications.
        </p>

        {/* CTA Actions */}
        <div className="flex flex-col sm:flex-row gap-3.5 pt-3">
          <a
            href="/login"
            className="px-7 py-3.5 rounded-full bg-[#0071E3] hover:bg-[#0077ED] active:scale-[0.98] text-white font-medium transition-all shadow-sm flex items-center justify-center text-base"
          >
            Launch Builder Dashboard
          </a>
          <a
            href="/admin"
            className="px-7 py-3.5 rounded-full bg-[#F5F5F7] hover:bg-[#E8E8ED] active:scale-[0.98] text-[#1D1D1F] font-medium transition-all flex items-center justify-center text-base"
          >
            Admin Control Panel
          </a>
        </div>

        {/* Workflow Strip */}
        <div className="w-full max-w-4xl rounded-3xl bg-[#F5F5F7] border border-black/[0.06] p-8 mt-14 shadow-[0_2px_16px_rgba(0,0,0,0.03)]">
          <div className="flex flex-col md:flex-row items-center justify-between gap-6 text-xs font-medium text-[#6E6E73]">
            <div className="flex items-center space-x-2.5 bg-white px-4 py-2.5 rounded-2xl border border-black/[0.05] shadow-xs">
              <span className="w-2 h-2 rounded-full bg-[#0071E3]" />
              <span className="text-[#1D1D1F]">1. Enter Specs</span>
            </div>
            <div className="hidden md:block h-[1px] flex-1 bg-black/[0.08]" />
            <div className="flex items-center space-x-2.5 bg-white px-4 py-2.5 rounded-2xl border border-black/[0.05] shadow-xs">
              <span className="w-2 h-2 rounded-full bg-indigo-500" />
              <span className="text-[#1D1D1F]">2. Contract &amp; DAG</span>
            </div>
            <div className="hidden md:block h-[1px] flex-1 bg-black/[0.08]" />
            <div className="flex items-center space-x-2.5 bg-white px-4 py-2.5 rounded-2xl border border-black/[0.05] shadow-xs">
              <span className="w-2 h-2 rounded-full bg-amber-500" />
              <span className="text-[#1D1D1F]">3. Security &amp; QA Loop</span>
            </div>
            <div className="hidden md:block h-[1px] flex-1 bg-black/[0.08]" />
            <div className="flex items-center space-x-2.5 bg-white px-4 py-2.5 rounded-2xl border border-black/[0.05] shadow-xs">
              <span className="w-2 h-2 rounded-full bg-emerald-500" />
              <span className="text-[#1D1D1F]">4. SRE Deployment</span>
            </div>
          </div>
        </div>

      </main>

      {/* Footer */}
      <footer className="border-t border-black/[0.06] py-6 bg-[#F5F5F7]/70 text-xs text-[#86868B]">
        <div className="max-w-6xl mx-auto px-6 flex flex-col sm:flex-row items-center justify-between gap-4">
          <p>© 2026 Valkyrie Inc. All rights reserved.</p>
          <div className="flex space-x-6">
            <a href="https://github.com" target="_blank" rel="noopener noreferrer" className="hover:text-[#1D1D1F] transition-colors">GitHub App</a>
            <a href="/admin" className="hover:text-[#1D1D1F] transition-colors">Telemetry Specs</a>
          </div>
        </div>
      </footer>

    </div>
  );
}
