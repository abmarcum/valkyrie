"use client";

import React, { useEffect, useState, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ORCHESTRATOR_URL } from "@/lib/config";

function OAuthCallbackHandler() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [status, setStatus] = useState("Exchanging authorization code...");
  const [error, setError] = useState("");

  useEffect(() => {
    const code = searchParams.get("code");
    const returnedState = searchParams.get("state");
    if (!code) {
      setError("No authorization code provided in the callback URL.");
      return;
    }

    const expectedState = typeof window !== "undefined" ? sessionStorage.getItem("oauth_state") : null;
    if (expectedState && returnedState !== expectedState) {
      sessionStorage.removeItem("oauth_state");
      setError("Invalid OAuth state parameter. Please try signing in again.");
      return;
    }
    if (typeof window !== "undefined") {
      sessionStorage.removeItem("oauth_state");
    }

    const exchangeCode = async () => {
      try {
        const response = await fetch(`${ORCHESTRATOR_URL}/oauth/token`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            code,
            grant_type: "authorization_code"
          })
        });

        if (response.ok) {
          const data = await response.json();
          localStorage.setItem("token", data.access_token);
          setStatus("Authentication successful! Redirecting...");
          setTimeout(() => {
            router.push("/dashboard");
          }, 1000);
        } else {
          const errData = await response.json();
          setError(errData.error || "Failed to exchange authorization code.");
        }
      } catch (err) {
        console.error("Token exchange error:", err);
        setError("Network error communicating with the authentication server.");
      }
    };

    exchangeCode();
  }, [searchParams, router]);

  return (
    <div className="w-full max-w-md bg-white border border-black/[0.08] rounded-3xl p-8 text-center space-y-4 shadow-[0_8px_30px_rgba(0,0,0,0.06)]">
      {!error && (
        <div className="w-10 h-10 rounded-full border-2 border-[#E5E5EA] border-t-[#0071E3] animate-spin mx-auto mb-2" />
      )}
      <h2 className="text-xl font-semibold tracking-[-0.02em] text-[#1D1D1F]">Valkyrie Authentication</h2>
      
      {error ? (
        <div className="space-y-4">
          <p className="text-sm text-red-600 font-medium">{error}</p>
          <button
            onClick={() => router.push("/login")}
            className="px-5 py-2.5 rounded-full bg-[#0071E3] hover:bg-[#0077ED] text-white text-xs font-medium transition-colors cursor-pointer"
          >
            Back to Sign In
          </button>
        </div>
      ) : (
        <p className="text-sm text-[#6E6E73]">{status}</p>
      )}
    </div>
  );
}

export default function OAuthCallback() {
  return (
    <div className="min-h-screen bg-[#F5F5F7] text-[#1D1D1F] flex items-center justify-center px-6 font-sans">
      <Suspense fallback={
        <div className="w-full max-w-md bg-white border border-black/[0.08] rounded-3xl p-8 text-center space-y-4 shadow-[0_8px_30px_rgba(0,0,0,0.06)]">
          <div className="w-10 h-10 rounded-full border-2 border-[#E5E5EA] border-t-[#0071E3] animate-spin mx-auto mb-2" />
          <h2 className="text-xl font-semibold tracking-[-0.02em] text-[#1D1D1F]">Valkyrie Authentication</h2>
          <p className="text-sm text-[#6E6E73]">Loading callback context...</p>
        </div>
      }>
        <OAuthCallbackHandler />
      </Suspense>
    </div>
  );
}
