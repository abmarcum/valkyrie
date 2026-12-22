"use client";

import React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

export interface HeaderUser {
  id: string;
  username: string;
  email: string;
  role: string;
  tenantId: string;
}

export function AppHeader({
  user,
  activePage,
}: {
  user: HeaderUser | null;
  activePage?: "dashboard" | "project" | "benchmarks" | "admin";
}) {
  const router = useRouter();

  const handleLogout = async () => {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    router.push("/login");
  };

  return (
    <header className="bg-white/85 backdrop-blur-xl border-b border-black/[0.06] sticky top-0 z-30">
      <div className="max-w-7xl mx-auto px-5 sm:px-6 h-16 flex items-center justify-between gap-4">
        <div className="flex items-center gap-6">
          <Link
            href="/dashboard"
            className="flex items-center gap-2.5 hover:opacity-80 transition-opacity"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/valkyrie-logo.jpg"
              alt="Valkyrie"
              className="w-8 h-8 rounded-xl object-cover shadow-xs ring-1 ring-black/[0.08]"
            />
            <span className="font-semibold text-base tracking-[-0.02em] text-[#1D1D1F]">
              Valkyrie
            </span>
            <span className="hidden sm:inline-block px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#F5F5F7] text-[#6E6E73] border border-black/[0.06]">
              Vercel Native
            </span>
          </Link>

          {user && (
            <nav className="flex items-center gap-1">
              <Link
                href="/dashboard"
                className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
                  activePage === "dashboard"
                    ? "bg-[#1D1D1F] text-white"
                    : "text-[#6E6E73] hover:text-[#1D1D1F] hover:bg-[#F5F5F7]"
                }`}
              >
                Studio
              </Link>
              <Link
                href="/benchmarks"
                className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
                  activePage === "benchmarks"
                    ? "bg-[#1D1D1F] text-white"
                    : "text-[#6E6E73] hover:text-[#1D1D1F] hover:bg-[#F5F5F7]"
                }`}
              >
                A/B Benchmarks
              </Link>
              {user.role === "admin" && (
                <Link
                  href="/admin"
                  className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
                    activePage === "admin"
                      ? "bg-[#1D1D1F] text-white"
                      : "text-[#6E6E73] hover:text-[#1D1D1F] hover:bg-[#F5F5F7]"
                  }`}
                >
                  Admin &amp; Vault
                </Link>
              )}
            </nav>
          )}
        </div>

        {user && (
          <div className="flex items-center gap-3">
            <div className="hidden sm:flex items-center gap-2 text-xs text-[#6E6E73]">
              <span className="font-medium text-[#1D1D1F]">{user.username}</span>
              <span className="px-2 py-0.5 rounded-full bg-[#F5F5F7] border border-black/[0.06] text-[10px] font-semibold uppercase tracking-wide">
                {user.role}
              </span>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              className="px-3.5 py-1.5 rounded-full text-xs font-medium bg-[#F5F5F7] hover:bg-[#E8E8ED] text-[#1D1D1F] transition-colors cursor-pointer"
            >
              Sign Out
            </button>
          </div>
        )}
      </div>
    </header>
  );
}
