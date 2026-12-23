import Link from "next/link";

export default function HomePage() {
  return (
    <div className="min-h-screen bg-[#F5F5F7] text-[#1D1D1F] flex flex-col">
      <header className="bg-white/85 backdrop-blur-xl border-b border-black/[0.06] sticky top-0 z-20">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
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

      <main className="flex-1 max-w-5xl mx-auto px-6 py-20 sm:py-28 flex flex-col items-center text-center">
        <h1 className="text-4xl sm:text-6xl font-semibold tracking-[-0.04em] text-[#1D1D1F] max-w-3xl leading-[1.08]">
          Build enterprise apps from a prompt or architecture spec.
        </h1>

        <p className="mt-5 text-base sm:text-lg text-[#6E6E73] max-w-xl leading-relaxed">
          Plan specs, generate tested code across six languages, run security and quality checks,
          and ship directly to GitHub.
        </p>

        <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
          <Link
            href="/dashboard"
            className="px-7 py-3.5 rounded-full bg-[#0071E3] hover:bg-[#0077ED] text-white text-sm font-medium shadow-sm transition-all"
          >
            Open Studio
          </Link>
          <Link
            href="/login"
            className="px-7 py-3.5 rounded-full bg-white hover:bg-[#FAFAFC] border border-black/[0.08] text-[#1D1D1F] text-sm font-medium transition-all"
          >
            Sign In
          </Link>
        </div>

        <div className="mt-20 grid grid-cols-1 md:grid-cols-3 gap-5 w-full text-left">
          <div className="bg-white rounded-3xl p-6 border border-black/[0.06] shadow-[0_2px_16px_rgba(0,0,0,0.04)]">
            <h2 className="text-base font-semibold tracking-[-0.02em]">
              Prompt or Architecture
            </h2>
            <p className="mt-2 text-sm text-[#6E6E73] leading-relaxed">
              Start with a prompt, an architecture spec, or an existing GitHub repository.
            </p>
          </div>
          <div className="bg-white rounded-3xl p-6 border border-black/[0.06] shadow-[0_2px_16px_rgba(0,0,0,0.04)]">
            <h2 className="text-base font-semibold tracking-[-0.02em]">
              Review Before Code
            </h2>
            <p className="mt-2 text-sm text-[#6E6E73] leading-relaxed">
              Inspect PRDs, OpenAPI contracts, and dependency waves before generating code.
            </p>
          </div>
          <div className="bg-white rounded-3xl p-6 border border-black/[0.06] shadow-[0_2px_16px_rgba(0,0,0,0.04)]">
            <h2 className="text-base font-semibold tracking-[-0.02em]">
              Audited &amp; Ready to Ship
            </h2>
            <p className="mt-2 text-sm text-[#6E6E73] leading-relaxed">
              Automated security scans, quality gates, infrastructure files, and one-click PRs.
            </p>
          </div>
        </div>
      </main>
    </div>
  );
}
