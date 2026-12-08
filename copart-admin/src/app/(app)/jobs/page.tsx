"use client";
import { useCallback, useEffect, useState } from "react";

type Run = {
  id: string;
  jobName: string;
  status: string;
  trigger: string;
  startedAt: string | null;
  finishedAt: string | null;
  exitCode: number | null;
  lotsSeen: number | null;
  lotsWritten: number | null;
  message: string | null;
  createdAt: string;
  user: { email: string } | null;
};

const JOBS = [
  {
    name: "catalog",
    label: "Full catalog crawl",
    desc: "Walk every sale yard and upsert all lots. Long running.",
  },
  {
    name: "incremental",
    label: "Incremental refresh",
    desc: "Refresh recently-changed lots only.",
  },
  {
    name: "enrich",
    label: "Detail enrichment",
    desc: "Fetch images, damage panels, and announcements per lot.",
  },
];

function badgeFor(s: string) {
  if (s === "success") return "good";
  if (s === "failed") return "bad";
  if (s === "running") return "warn";
  if (s === "queued") return "neutral";
  return "neutral";
}

function dur(a: string | null, b: string | null) {
  if (!a) return "—";
  const end = b ? new Date(b).getTime() : Date.now();
  const s = Math.max(0, Math.floor((end - new Date(a).getTime()) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

export default function JobsPage() {
  const [runs, setRuns] = useState<Run[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ t: "ok" | "err"; m: string } | null>(null);
  const [openRun, setOpenRun] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await fetch("/api/jobs");
    const d = await r.json();
    if (r.ok) setRuns(d.runs);
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, [load]);

  async function start(job: string) {
    setBusy(job);
    setMsg(null);
    try {
      const r = await fetch("/api/jobs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ job }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "Failed to queue");
      setMsg({ t: "ok", m: `Queued ${job}. The worker will pick it up.` });
      await load();
    } catch (e) {
      setMsg({ t: "err", m: e instanceof Error ? e.message : "Failed" });
    } finally {
      setBusy(null);
    }
  }

  async function cancel(id: string) {
    setBusy(id);
    try {
      const r = await fetch(`/api/jobs/${id}`, { method: "DELETE" });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "Failed to cancel");
      setMsg({ t: "ok", m: "Run cancelled." });
      await load();
    } catch (e) {
      setMsg({ t: "err", m: e instanceof Error ? e.message : "Failed" });
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <div className="topbar">
        <h1>Jobs</h1>
        <div className="spacer" />
        <span className="muted" style={{ fontSize: 12 }}>
          polled every 5s
        </span>
      </div>

      <div className="content">
        {msg && (
          <div
            className={"toast" + (msg.t === "err" ? " err" : "")}
            role="status"
          >
            {msg.m}
          </div>
        )}

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(270px, 1fr))",
            gap: 12,
            marginBottom: 8,
          }}
        >
          {JOBS.map((j) => {
            const active = runs.find(
              (r) =>
                r.jobName === j.name &&
                (r.status === "queued" || r.status === "running")
            );
            return (
              <div className="card" key={j.name}>
                <div style={{ fontWeight: 600, marginBottom: 2 }}>{j.label}</div>
                <p className="muted" style={{ fontSize: 12.5, margin: "0 0 12px" }}>
                  {j.desc}
                </p>
                <div className="row">
                  <button
                    className="btn primary sm"
                    disabled={busy !== null || Boolean(active)}
                    onClick={() => start(j.name)}
                  >
                    {active
                      ? active.status === "running"
                        ? "Running…"
                        : "Queued…"
                      : busy === j.name
                        ? "Starting…"
                        : "Run now"}
                  </button>
                  {active && (
                    <button
                      className="btn danger sm"
                      disabled={busy !== null}
                      onClick={() => cancel(active.id)}
                    >
                      Cancel
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        <div className="section-title">Run history</div>
        <div className="card" style={{ padding: 0, overflow: "hidden" }}>
          <div style={{ overflow: "auto", maxHeight: "calc(100vh - 400px)" }}>
            <table>
              <thead>
                <tr>
                  <th style={{ cursor: "default" }}>Job</th>
                  <th style={{ cursor: "default" }}>Status</th>
                  <th style={{ cursor: "default" }}>Trigger</th>
                  <th style={{ cursor: "default" }}>By</th>
                  <th style={{ cursor: "default" }}>Started</th>
                  <th style={{ cursor: "default" }}>Duration</th>
                  <th style={{ cursor: "default" }}>Lots</th>
                  <th style={{ cursor: "default" }}></th>
                </tr>
              </thead>
              <tbody>
                {runs.length === 0 && (
                  <tr>
                    <td colSpan={8} className="muted">
                      No runs yet.
                    </td>
                  </tr>
                )}
                {runs.map((r) => (
                  <tr key={r.id}>
                    <td>{r.jobName}</td>
                    <td>
                      <span className={"badge " + badgeFor(r.status)}>
                        {r.status}
                      </span>
                    </td>
                    <td className="muted">{r.trigger}</td>
                    <td className="muted">{r.user?.email ?? "system"}</td>
                    <td className="muted">
                      {r.startedAt
                        ? new Date(r.startedAt)
                            .toISOString()
                            .replace("T", " ")
                            .slice(0, 16)
                        : "—"}
                    </td>
                    <td className="muted">{dur(r.startedAt, r.finishedAt)}</td>
                    <td className="muted">{r.lotsWritten ?? "—"}</td>
                    <td>
                      <button
                        className="btn sm"
                        onClick={() => setOpenRun(r.id)}
                      >
                        Log
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <p className="muted" style={{ fontSize: 12, marginTop: 14 }}>
          Jobs are executed by the worker process, which needs a Browserless CDP
          endpoint. On Vercel there is no worker — run it on a VPS or Docker host
          against the same database.
        </p>
      </div>

      {openRun && (
        <RunDrawer id={openRun} onClose={() => setOpenRun(null)} />
      )}
    </>
  );
}

function RunDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const [run, setRun] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const load = () =>
      fetch(`/api/jobs/${id}`)
        .then(async (r) => {
          const d = await r.json();
          if (!r.ok) throw new Error(d.error ?? "Failed");
          if (alive) setRun(d.run);
        })
        .catch((e) => alive && setErr(e.message));
    void load();
    const t = setInterval(load, 4000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [id]);

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <div className="drawer" onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h2>{run?.jobName ?? "Run"}</h2>
          <button className="btn sm" onClick={onClose}>
            Close
          </button>
        </div>
        {err && <p style={{ color: "var(--bad)" }}>{err}</p>}
        {run && (
          <>
            <dl className="kv">
              <dt>Status</dt>
              <dd>
                <span className={"badge " + badgeFor(run.status)}>
                  {run.status}
                </span>
              </dd>
              <dt>Exit code</dt>
              <dd>{run.exitCode ?? "—"}</dd>
              <dt>Trigger</dt>
              <dd>{run.trigger}</dd>
              <dt>Lots seen</dt>
              <dd>{run.lotsSeen ?? "—"}</dd>
              <dt>Lots written</dt>
              <dd>{run.lotsWritten ?? "—"}</dd>
              <dt>Message</dt>
              <dd>{run.message ?? "—"}</dd>
            </dl>
            <div className="section-title">Log</div>
            <div className="log">{run.log || "No log output yet."}</div>
          </>
        )}
      </div>
    </div>
  );
}
