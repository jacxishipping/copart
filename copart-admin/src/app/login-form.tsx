"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Eye, EyeOff } from "lucide-react";
import { Alert } from "@/components/ui";

export default function LoginForm() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const r = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "Sign-in failed");
      router.replace("/dashboard");
      router.refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Sign-in failed");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      <div className="field">
        <label htmlFor="email">Email Address</label>
        <input
          id="email"
          type="email"
          autoComplete="username"
          autoFocus
          placeholder="you@company.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
          aria-invalid={err ? true : undefined}
        />
      </div>

      <div className="field">
        <label htmlFor="password">Password</label>
        <div className="relative">
          <input
            id="password"
            type={show ? "text" : "password"}
            autoComplete="current-password"
            placeholder="••••••••••••"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            aria-invalid={err ? true : undefined}
            style={{ paddingRight: 42 }}
          />
          <button
            type="button"
            className="btn ghost icon"
            onClick={() => setShow((v) => !v)}
            style={{
              position: "absolute",
              right: 3,
              top: "50%",
              transform: "translateY(-50%)",
            }}
            aria-label={show ? "Hide password" : "Show password"}
          >
            {show ? <EyeOff size={15} /> : <Eye size={15} />}
          </button>
        </div>
      </div>

      {err && <Alert tone="err">{err}</Alert>}

      <button
        type="submit"
        className="btn primary w-full"
        style={{ minHeight: 40 }}
        disabled={busy}
      >
        {busy ? "Signing in…" : "Continue"}
        {!busy && <ArrowRight size={14} />}
      </button>
    </form>
  );
}
