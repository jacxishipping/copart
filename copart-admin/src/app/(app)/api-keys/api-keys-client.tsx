"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { GeistCopyButton } from "@/components/geist/controls";
import { PageHeader } from "@/components/shell";
import { Alert, Toast, useToast } from "@/components/ui";
import { orDash, stamp } from "@/lib/format";

type ApiKeyRow = {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  rateLimitPerMin: number;
  monthlyQuota: number | null;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  requests24h: number;
  requestsMonth: number;
  status: "active" | "revoked" | "expired";
  user?: { email: string; role: string };
};

type EndpointStat = {
  method: string;
  path: string;
  requests7d: number;
  avgDurationMs: number;
};

type LogRow = {
  id: string;
  method: string;
  path: string;
  status: number;
  durationMs: number;
  ip: string | null;
  createdAt: string;
  apiKey?: { name: string; prefix: string } | null;
};

const ALL_SCOPES = [
  { id: "read", desc: "Read lots, sales, yards, VINs, facets, stats, and job status" },
  { id: "write", desc: "Manage watches, saved searches, alerts, and webhooks" },
  { id: "jobs", desc: "Trigger on-demand lot refreshes and scraper jobs" },
  { id: "admin", desc: "Administrative API access" },
];

export function ApiKeysClient({
  role,
  isAdmin,
  allowedScopes,
}: {
  role: string;
  isAdmin: boolean;
  allowedScopes: string[];
}) {
  const [keys, setKeys] = useState<ApiKeyRow[]>([]);
  const [logs, setLogs] = useState<LogRow[]>([]);
  const [topEndpoints, setTopEndpoints] = useState<EndpointStat[]>([]);
  const [showAll, setShowAll] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [createdSecret, setCreatedSecret] = useState<{ name: string; rawKey: string } | null>(
    null
  );
  const { toast, show } = useToast();

  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<string[]>(["read"]);
  const [rateLimit, setRateLimit] = useState("120");
  const [monthlyQuota, setMonthlyQuota] = useState("");
  const [expiresInDays, setExpiresInDays] = useState("");

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/api-keys${showAll ? "?all=1" : ""}`);
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "Failed to load API keys");
      setKeys(d.keys ?? []);
      setLogs(d.recentLogs ?? []);
      setTopEndpoints(d.topEndpoints ?? []);
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed");
    }
  }, [showAll]);

  useEffect(() => {
    void load();
  }, [load]);

  function toggleScope(s: string) {
    setScopes((prev) =>
      prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]
    );
  }

  async function createKey(e: React.FormEvent) {
    e.preventDefault();
    if (scopes.length === 0) {
      show("err", "Select at least one scope.");
      return;
    }
    setBusy(true);
    try {
      const r = await fetch("/api/api-keys", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name,
          scopes,
          rateLimitPerMin: Number(rateLimit) || 120,
          monthlyQuota: monthlyQuota ? Number(monthlyQuota) : null,
          expiresInDays: expiresInDays ? Number(expiresInDays) : null,
        }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "Failed to create key");
      setCreatedSecret({ name: d.apiKey.name, rawKey: d.rawKey });
      setName("");
      setScopes(["read"]);
      setRateLimit("120");
      setMonthlyQuota("");
      setExpiresInDays("");
      setAdding(false);
      show("ok", `Created API key "${d.apiKey.name}"`);
      await load();
    } catch (e) {
      show("err", e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(false);
    }
  }

  async function revokeKey(k: ApiKeyRow) {
    setBusy(true);
    try {
      const r = await fetch(`/api/api-keys/${k.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ revoke: true }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "Failed to revoke");
      show("ok", `Revoked ${k.name}`);
      await load();
    } catch (e) {
      show("err", e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(false);
    }
  }

  async function deleteKey(k: ApiKeyRow) {
    setBusy(true);
    try {
      const r = await fetch(`/api/api-keys/${k.id}`, { method: "DELETE" });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "Failed to delete");
      show("ok", `Deleted ${k.name}`);
      await load();
    } catch (e) {
      show("err", e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(false);
    }
  }

  async function copyToken(raw: string) {
    try {
      await navigator.clipboard.writeText(raw);
      show("ok", "API key copied to clipboard.");
    } catch {
      show("err", "Clipboard unavailable — copy the key manually.");
    }
  }

  const activeCount = keys.filter((k) => k.status === "active").length;

  return (
    <>
      <PageHeader
        title="API Keys"
        sub={`${activeCount} active key${activeCount === 1 ? "" : "s"} · role: ${role}`}
      >
        <div className="row" style={{ gap: 8 }}>
          <Link href="/docs" className="btn ghost sm">
            Open API Docs
          </Link>
          {isAdmin && (
            <button
              className="btn ghost sm"
              onClick={() => setShowAll((v) => !v)}
            >
              {showAll ? "My keys only" : "All users"}
            </button>
          )}
          <button
            className="btn primary sm"
            onClick={() => setAdding((v) => !v)}
            aria-expanded={adding}
          >
            {adding ? "Cancel" : "Create API key"}
          </button>
        </div>
      </PageHeader>

      <div className="content">
        <Toast toast={toast} />

        {err && (
          <div style={{ marginBottom: 12 }}>
            <Alert tone="err">{err}</Alert>
          </div>
        )}

        {createdSecret && (
          <div className="card" style={{ marginBottom: 16, borderColor: "var(--accent)" }}>
            <div className="row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
              <strong style={{ fontSize: 13 }}>
                New key created: {createdSecret.name}
              </strong>
              <button
                className="btn ghost sm"
                onClick={() => setCreatedSecret(null)}
              >
                Dismiss
              </button>
            </div>
            <p className="muted" style={{ fontSize: 12, margin: "0 0 10px" }}>
              Copy this token now. For security it is hashed in the database and will never be displayed again.
            </p>
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              <code
                className="mono"
                style={{
                  flex: 1,
                  padding: "8px 10px",
                  borderRadius: 6,
                  background: "var(--surface-2, rgba(128,128,128,0.1))",
                  fontSize: 12.5,
                  wordBreak: "break-all",
                }}
              >
                {createdSecret.rawKey}
              </code>
              <GeistCopyButton
                value={createdSecret.rawKey}
                label="API key copied to clipboard"
                className="primary"
              >
                Copy key
              </GeistCopyButton>
            </div>
          </div>
        )}

        {adding && (
          <div className="card" style={{ marginBottom: 16 }}>
            <strong style={{ fontSize: 13 }}>Create API key</strong>
            <form onSubmit={createKey} style={{ marginTop: 14 }}>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))",
                  gap: 12,
                  alignItems: "end",
                }}
              >
                <div>
                  <label htmlFor="ak-name">Name</label>
                  <input
                    id="ak-name"
                    type="text"
                    placeholder="e.g. Mobile app or Bid monitor"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    required
                    maxLength={80}
                    autoFocus
                    style={{ width: "100%" }}
                  />
                </div>
                <div>
                  <label htmlFor="ak-rl">Rate limit (req / min)</label>
                  <input
                    id="ak-rl"
                    type="number"
                    min={1}
                    max={10000}
                    value={rateLimit}
                    onChange={(e) => setRateLimit(e.target.value)}
                    style={{ width: "100%" }}
                  />
                </div>
                <div>
                  <label htmlFor="ak-mq">Monthly quota (optional)</label>
                  <input
                    id="ak-mq"
                    type="number"
                    min={1}
                    placeholder="Unlimited"
                    value={monthlyQuota}
                    onChange={(e) => setMonthlyQuota(e.target.value)}
                    style={{ width: "100%" }}
                  />
                </div>
                <div>
                  <label htmlFor="ak-exp">Expiration</label>
                  <select
                    id="ak-exp"
                    value={expiresInDays}
                    onChange={(e) => setExpiresInDays(e.target.value)}
                    style={{ width: "100%" }}
                  >
                    <option value="">Never expires</option>
                    <option value="7">7 days</option>
                    <option value="30">30 days</option>
                    <option value="90">90 days</option>
                    <option value="365">365 days</option>
                  </select>
                </div>
                <button className="btn primary" disabled={busy}>
                  Generate key
                </button>
              </div>

              <div style={{ marginTop: 14 }}>
                <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>
                  Scopes (bounded by your {role} role)
                </div>
                <div className="row" style={{ gap: 14, flexWrap: "wrap" }}>
                  {ALL_SCOPES.map((s) => {
                    const permitted = allowedScopes.includes(s.id);
                    const checked = scopes.includes(s.id);
                    return (
                      <label
                        key={s.id}
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 6,
                          fontSize: 12.5,
                          opacity: permitted ? 1 : 0.45,
                          cursor: permitted ? "pointer" : "not-allowed",
                        }}
                        title={s.desc}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={!permitted}
                          onChange={() => toggleScope(s.id)}
                        />
                        <span className="mono">{s.id}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            </form>
          </div>
        )}

        <div className="tablecard">
          <div className="tablescroll">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Prefix</th>
                  {showAll && <th>Owner</th>}
                  <th>Scopes</th>
                  <th className="right">Limit/min</th>
                  <th className="right">Month / Quota</th>
                  <th className="right">Req (24h)</th>
                  <th>Last used</th>
                  <th>Status</th>
                  <th style={{ width: 150 }} />
                </tr>
              </thead>
              <tbody>
                {keys.map((k) => (
                  <tr key={k.id}>
                    <td>
                      <strong>{k.name}</strong>
                      {k.expiresAt && (
                        <div className="faint" style={{ fontSize: 11 }}>
                          Expires {stamp(k.expiresAt)}
                        </div>
                      )}
                    </td>
                    <td className="mono muted">{k.prefix}…</td>
                    {showAll && <td className="muted">{k.user?.email ?? "—"}</td>}
                    <td>
                      <div className="row" style={{ gap: 4, flexWrap: "wrap" }}>
                        {k.scopes.map((s) => (
                          <span key={s} className="badge neutral">
                            {s}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="right mono">{k.rateLimitPerMin}</td>
                    <td className="right mono">
                      {k.requestsMonth.toLocaleString()}
                      {k.monthlyQuota ? ` / ${k.monthlyQuota.toLocaleString()}` : " / ∞"}
                    </td>
                    <td className="right mono">{k.requests24h}</td>
                    <td className="muted">{orDash(stamp(k.lastUsedAt))}</td>
                    <td>
                      <span
                        className={`badge ${
                          k.status === "active"
                            ? "ok"
                            : k.status === "revoked"
                              ? "err"
                              : "warn"
                        }`}
                      >
                        {k.status}
                      </span>
                    </td>
                    <td>
                      <div className="row" style={{ gap: 6, justifyContent: "flex-end" }}>
                        {k.status === "active" && (
                          <button
                            className="btn ghost sm"
                            disabled={busy}
                            onClick={() => revokeKey(k)}
                          >
                            Revoke
                          </button>
                        )}
                        <button
                          className="btn danger sm"
                          disabled={busy}
                          onClick={() => deleteKey(k)}
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
                {keys.length === 0 && (
                  <tr>
                    <td colSpan={showAll ? 9 : 8} className="muted" style={{ padding: 20 }}>
                      No API keys yet. Create one to call <span className="mono">/api/v1/*</span> with{" "}
                      <span className="mono">Authorization: Bearer &lt;key&gt;</span>.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        {topEndpoints.length > 0 && (
          <>
            <div className="section-title">Top endpoints (7 days)</div>
            <div className="tablecard" style={{ marginBottom: 16 }}>
              <div className="tablescroll">
                <table>
                  <thead>
                    <tr>
                      <th>Method</th>
                      <th>Endpoint</th>
                      <th className="right">Requests (7d)</th>
                      <th className="right">Avg latency</th>
                    </tr>
                  </thead>
                  <tbody>
                    {topEndpoints.map((e) => (
                      <tr key={`${e.method}-${e.path}`}>
                        <td className="mono">{e.method}</td>
                        <td className="mono">{e.path}</td>
                        <td className="right mono">{e.requests7d.toLocaleString()}</td>
                        <td className="right mono muted">{e.avgDurationMs} ms</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}

        <div className="section-title">Recent API requests</div>
        <div className="tablecard">
          <div className="tablescroll">
            <table>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Method</th>
                  <th>Path</th>
                  <th>Key</th>
                  <th className="right">Status</th>
                  <th className="right">Latency</th>
                </tr>
              </thead>
              <tbody>
                {logs.map((l) => (
                  <tr key={l.id}>
                    <td className="muted">{stamp(l.createdAt)}</td>
                    <td className="mono">{l.method}</td>
                    <td className="mono">{l.path}</td>
                    <td className="muted">
                      {l.apiKey ? `${l.apiKey.name} (${l.apiKey.prefix}…)` : "session"}
                    </td>
                    <td className="right">
                      <span
                        className={`badge ${
                          l.status < 300 ? "ok" : l.status < 500 ? "warn" : "err"
                        }`}
                      >
                        {l.status}
                      </span>
                    </td>
                    <td className="right mono muted">{l.durationMs} ms</td>
                  </tr>
                ))}
                {logs.length === 0 && (
                  <tr>
                    <td colSpan={6} className="muted" style={{ padding: 20 }}>
                      No API key requests logged yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </>
  );
}
