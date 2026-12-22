"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

export default function LoginPage() {
  const router = useRouter();
  const [quickEnabled, setQuickEnabled] = useState(true);
  const [oidcEnabled, setOidcEnabled] = useState(false);
  const [authMode, setAuthMode] = useState<"quick" | "password">("quick");
  const [email, setEmail] = useState("admin");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch("/api/auth/me")
      .then((r) => r.json())
      .then((data) => {
        if (data.authenticated) {
          router.replace("/dashboard");
          return;
        }
        if (data.quickLoginEnabled === false) {
          setQuickEnabled(false);
          setAuthMode("password");
        }
        if (data.oidcEnabled) {
          setOidcEnabled(true);
        }
      })
      .catch(() => {});
  }, [router]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) {
      setError("Please enter a username or email.");
      return;
    }
    if (authMode === "password" && !password) {
      setError("Please enter your password.");
      return;
    }

    setError("");
    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: authMode,
          email: email.trim(),
          ...(authMode === "password" ? { password } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.user) {
        router.push("/dashboard");
      } else {
        setError(data.error || "Sign in failed.");
      }
    } catch {
      setError("Network error while signing in.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F5F5F7] text-[#1D1D1F] flex flex-col justify-between">
      <header className="bg-white/80 backdrop-blur-xl border-b border-black/[0.06] sticky top-0 z-10">
        <div className="max-w-6xl w-full mx-auto px-6 h-16 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-2.5 hover:opacity-80 transition-opacity">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/valkyrie-logo.jpg"
              alt="Valkyrie"
              className="w-8 h-8 rounded-xl object-cover shadow-xs ring-1 ring-black/[0.08]"
            />
            <span className="font-semibold text-lg tracking-[-0.02em]">Valkyrie</span>
          </Link>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-md bg-white border border-black/[0.08] rounded-3xl p-8 sm:p-10 shadow-[0_8px_30px_rgba(0,0,0,0.06)] space-y-7">
          <div className="text-center space-y-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/valkyrie-logo.jpg"
              alt="Valkyrie"
              className="w-12 h-12 rounded-2xl object-cover mx-auto mb-3 shadow-xs ring-1 ring-black/[0.08]"
            />
            <h1 className="text-3xl font-semibold tracking-[-0.03em]">Welcome to Valkyrie</h1>
            <p className="text-sm text-[#6E6E73]">
              Sign in to generate and manage enterprise applications.
            </p>
          </div>

          {quickEnabled && (
            <div className="grid grid-cols-2 bg-[#F5F5F7] p-1 rounded-2xl border border-black/[0.05]">
              <button
                type="button"
                onClick={() => {
                  setAuthMode("quick");
                  setError("");
                }}
                className={`py-2 rounded-xl text-xs font-medium transition-all cursor-pointer ${
                  authMode === "quick"
                    ? "bg-white text-[#1D1D1F] shadow-xs"
                    : "text-[#6E6E73] hover:text-[#1D1D1F]"
                }`}
              >
                Quick Start
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthMode("password");
                  setError("");
                }}
                className={`py-2 rounded-xl text-xs font-medium transition-all cursor-pointer ${
                  authMode === "password"
                    ? "bg-white text-[#1D1D1F] shadow-xs"
                    : "text-[#6E6E73] hover:text-[#1D1D1F]"
                }`}
              >
                Email &amp; Password
              </button>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-[#6E6E73] mb-1.5">
                {authMode === "quick" ? "Username (use 'admin' for full vault access)" : "Email or Username"}
              </label>
              <input
                type="text"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="admin or developer@company.com"
                className="w-full bg-white border border-[#D2D2D7] rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-[#0071E3] focus:ring-4 focus:ring-[#0071E3]/15 transition-all"
                required
              />
            </div>

            {authMode === "password" && (
              <div>
                <label className="block text-xs font-medium text-[#6E6E73] mb-1.5">Password</label>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full bg-white border border-[#D2D2D7] rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-[#0071E3] focus:ring-4 focus:ring-[#0071E3]/15 transition-all"
                  required
                />
              </div>
            )}

            {error && (
              <div className="px-4 py-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-600 font-medium">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-3 rounded-full bg-[#0071E3] hover:bg-[#0077ED] text-white text-sm font-medium transition-all disabled:opacity-50 cursor-pointer"
            >
              {submitting ? "Signing in…" : authMode === "quick" ? "Continue to Studio" : "Sign In"}
            </button>
          </form>

          {oidcEnabled && (
            <div className="pt-2 border-t border-black/[0.06]">
              <a
                href="/api/auth/oidc/login"
                className="w-full flex items-center justify-center py-3 rounded-full bg-[#1D1D1F] hover:bg-black text-white text-xs font-semibold transition-all"
              >
                Sign in with Enterprise OIDC SSO
              </a>
            </div>
          )}

          {authMode === "quick" && (
            <p className="text-[11px] text-[#86868B] text-center leading-relaxed">
              Quick Start is enabled for rapid onboarding. Set{" "}
              <code className="font-mono">ENABLE_QUICK_LOGIN=false</code> in Vercel env vars to enforce
              password-only enterprise access.
            </p>
          )}
        </div>
      </main>
    </div>
  );
}
