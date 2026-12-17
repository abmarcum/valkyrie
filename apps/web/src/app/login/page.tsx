"use client";

import React, { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { ORCHESTRATOR_URL } from "@/lib/config";
import { generateSecureRandomHex, getUserSession } from "@/lib/auth";

export default function Login() {
  const [username, setUsername] = useState("");
  const [error, setError] = useState("");
  const router = useRouter();

  useEffect(() => {
    // If valid non-expired token exists, direct to dashboard
    if (getUserSession()) {
      router.push("/dashboard");
    }
  }, [router]);

  const handleOAuthLogin = (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim()) {
      setError("Please enter a username to proceed.");
      return;
    }
    setError("");
    
    // Redirect to Mock OAuth Authorize endpoint using current domain origin and CSRF state nonce
    const client_id = "valkyrie-web";
    const origin = typeof window !== "undefined" ? window.location.origin : "";
    const redirect_uri = encodeURIComponent(`${origin}/oauth/callback`);
    const response_type = "code";
    const state = generateSecureRandomHex(16);
    if (typeof window !== "undefined") {
      sessionStorage.setItem("oauth_state", state);
    }
    const authUrl = `${ORCHESTRATOR_URL}/oauth/authorize?client_id=${client_id}&redirect_uri=${redirect_uri}&response_type=${response_type}&username=${encodeURIComponent(username.trim())}&state=${encodeURIComponent(state)}`;
    
    window.location.href = authUrl;
  };

  return (
    <div className="min-h-screen bg-[#F5F5F7] text-[#1D1D1F] flex flex-col justify-between font-sans">
      {/* Header */}
      <header className="bg-white/80 backdrop-blur-xl border-b border-black/[0.06] sticky top-0 z-10">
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
        </div>
      </header>

      {/* Main Card */}
      <main className="flex-1 flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-md bg-white border border-black/[0.08] rounded-3xl p-8 sm:p-10 shadow-[0_8px_30px_rgba(0,0,0,0.06)] space-y-7">
          <div className="text-center space-y-2">
            <img
              src="/valkyrie-logo.jpg"
              alt="Valkyrie"
              className="w-12 h-12 rounded-2xl object-cover mx-auto mb-3 shadow-sm ring-1 ring-black/[0.08]"
            />
            <h1 className="text-3xl font-semibold tracking-[-0.03em] text-[#1D1D1F]">
              Welcome back
            </h1>
            <p className="text-sm text-[#6E6E73]">
              Sign in with OAuth 2.0 to access your multi-agent workspaces.
            </p>
          </div>

          <form onSubmit={handleOAuthLogin} className="space-y-5">
            <div>
              <label className="block text-xs font-medium text-[#6E6E73] mb-1.5">
                Username
              </label>
              <input
                type="text"
                placeholder="e.g. admin, user_john, viewer_alice"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="w-full bg-white border border-[#D2D2D7] rounded-xl px-4 py-3 text-sm text-[#1D1D1F] placeholder:text-[#86868B] focus:outline-none focus:border-[#0071E3] focus:ring-4 focus:ring-[#0071E3]/15 transition-all"
                required
              />
              <p className="text-[11px] text-[#86868B] mt-2 leading-relaxed">
                New accounts are provisioned automatically with developer access. Administrators can assign roles from the Admin panel.
              </p>
            </div>

            {error && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200/80 text-xs text-red-600 font-medium">
                {error}
              </div>
            )}

            <button
              type="submit"
              className="w-full py-3 rounded-xl bg-[#0071E3] hover:bg-[#0077ED] active:scale-[0.99] text-white font-medium transition-all shadow-sm text-sm cursor-pointer"
            >
              Sign In via OAuth 2.0
            </button>
          </form>
        </div>
      </main>

      {/* Footer */}
      <footer className="border-t border-black/[0.06] py-5 bg-white/60 text-center text-xs text-[#86868B]">
        <p>© 2026 Valkyrie Swarm App. Secure OAuth 2.0 authentication active.</p>
      </footer>
    </div>
  );
}
