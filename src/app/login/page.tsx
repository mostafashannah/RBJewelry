"use client";
import { useState } from "react";

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    // Read directly from DOM in case autofill didn't fire onChange
    const form = e.currentTarget as HTMLFormElement;
    const pwdInput = form.querySelector<HTMLInputElement>('input[type="password"]');
    const actualPassword = pwdInput?.value || password;
    const emailInput = form.querySelector<HTMLInputElement>('input[type="email"]');
    const actualEmail = (emailInput?.value || email).trim();
    if (!actualEmail || !actualPassword) {
      setError("Enter your email and password");
      return;
    }
    setLoading(true);
    setError("");
    const res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: actualEmail, password: actualPassword }),
    });
    const data = await res.json();
    if (res.ok) {
      // Full page reload ensures the Set-Cookie header is committed before the next
      // request — prevents iOS PWA standalone mode from losing the session cookie.
      window.location.href = data.role === "LIMITED" ? "/inventory" : "/dashboard";
    } else {
      setError(data.error ?? "Incorrect credentials");
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#fafafa] flex items-center justify-center">
      <div className="bg-white border border-zinc-100 rounded-2xl p-8 w-full max-w-sm shadow-sm">
        <div className="text-center mb-8">
          <p className="text-xs tracking-widest uppercase font-semibold mb-1" style={{ color: "#c9a96e" }}>
            RB Jewelry
          </p>
          <h1 className="text-lg font-semibold text-zinc-900">Sign In</h1>
        </div>
        <form onSubmit={submit} className="space-y-3">
          <div>
            <label className="text-xs font-medium text-zinc-500 block mb-1">
              Email
            </label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              autoComplete="username"
              required
              className="w-full border border-zinc-200 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-zinc-400"
            />
          </div>
          <div>
            <label className="text-xs font-medium text-zinc-500 block mb-1">Password</label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onInput={(e) => setPassword((e.target as HTMLInputElement).value)}
              placeholder="Enter password"
              autoComplete="current-password"
              required
              className="w-full border border-zinc-200 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-zinc-400"
            />
          </div>
          {error && <p className="text-xs text-red-500">{error}</p>}
          <button
            type="submit"
            disabled={loading}
            className="w-full bg-zinc-900 text-white rounded-xl py-3 text-sm font-medium hover:bg-zinc-700 disabled:opacity-40 transition-colors mt-1"
          >
            {loading ? "Signing in…" : "Sign in"}
          </button>
        </form>

      </div>
    </div>
  );
}
