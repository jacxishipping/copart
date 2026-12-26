"use client";
import { useCallback, useEffect, useState } from "react";
import { PageHeader } from "@/components/shell";
import { Alert, Drawer, EmptyState, Toast, useToast } from "@/components/ui";
import { ago, duration, fmtInt, stamp, tone } from "@/lib/format";
import { Terminal } from "lucide-react";
import { StatusDot } from "@/components/geist/primitives";
import { IconPlay } from "@/components/icons";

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
    impact: "heavy",
  },
  {
    name: "incremental",
    label: "Incremental refresh",
    desc: "Refresh recently-changed lots only.",
    impact: "light",
  },
  {
    name: "enrich",
    label: "Detail enrichment",
    desc: "Fetch images, damage panels, and announcements per lot (Postgres-backed & shardable).",
    impact: "heavy",
  },
  {
    name: "sniper",
    label: "Auction sniper & sold tracker",
    desc: "Poll lots auctioning within [-3h, +90m] + watched lots for bid ticks, soldPrice, and auto-R2 archive.",
    impact: "light",
  },
];

type Sched = {
  name: string;
  enabled: boolean;
  cron: string | null;
  lastRunAt: string | null;
};

type WorkerStatus = {
  online: boolean;
  status: string;
  currentJobName?: string | null;
  currentRunId?: string | null;
  hostname?: string | null;
  lastSeenAt: string | null;
};

export default function JobsPage() {
  const [runs, setRuns] = useState<Run[]>([]);
  const [sched, setSched] = useState<Record<string, Sched>>({});
  const [worker, setWorker] = useState<WorkerStatus | null>(null);
  const [targetYards, setTargetYards] = useState("");
  const [targetStates, setTargetStates] = useState("");
  const [targetMaxYards, setTargetMaxYards] = useState("");
  const [targetShards, setTargetShards] = useState("");
  const [refreshLots, setRefreshLots] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [openRun, setOpenRun] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const { toast, show } = useToast();

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/jobs");
      const d = await r.json();
      if (r.ok) {
        setRuns(d.runs);
        if (d.worker) setWorker(d.worker);
        // Jobs only exist once a run has been enqueued, so key on name and
        // fall back to "never scheduled" for jobs with no row yet.
        const map: Record<string, Sched> = {};
        for (const j of d.jobs ?? []) {
          map[j.name] = {
            name: j.name,
            enabled: Boolean(j.enabled),
            cron: j.cron ?? null,
            lastRunAt: j.lastRunAt ?? null,
          };
        }
        setSched(map);
      }
    } catch {
      /* polling; a missed tick is not worth an error banner */
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, [load]);

  async function start(job: string) {
    setBusy(job);
    try {
      const body: Record<string, unknown> = { job };
      if (job === "catalog" || job === "incremental" || job === "enrich") {
        const shardsN = Number(targetShards);
        if (Number.isFinite(shardsN) && shardsN >= 2) body.shards = Math.min(16, Math.trunc(shardsN));
      }
      if (job === "catalog" || job === "incremental") {
        const yards = targetYards
          .split(/[\s,]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        const states = targetStates
          .split(/[\s,]+/)
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean);
        const maxY = Number(targetMaxYards);
        if (yards.length) body.yards = yards;
        if (states.length) body.states = states;
        if (Number.isFinite(maxY) && maxY > 0) body.maxYards = Math.trunc(maxY);
      } else if (job === "refresh") {
        const lotNumbers = refreshLots
          .split(/[\s,]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        if (!lotNumbers.length) {
          throw new Error("Enter at least one numeric lot number to refresh.");
        }
        body.lotNumbers = lotNumbers;
      }

      const r = await fetch("/api/jobs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "Failed to queue");
      show(
        "ok",
        d.shards > 1
          ? `Queued ${d.shards} parallel BullMQ shards for ${job} (${d.totalYards} yards).`
          : `Queued ${job}. The worker will pick it up.`
      );
      if (job === "refresh") setRefreshLots("");
      await load();
    } catch (e) {
      show("err", e instanceof Error ? e.message : "Failed");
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
      show("ok", "Run cancelled.");
      await load();
    } catch (e) {
      show("err", e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <PageHeader title="Jobs" sub="Crawls run on the worker process">
        <div className="row" style={{ gap: 10 }}>
          {worker && (
            <span
              className={`badge ${worker.online ? "ok" : "err"}`}
              title={
                worker.lastSeenAt
                  ? `Last heartbeat ${stamp(worker.lastSeenAt)}${worker.hostname ? ` (${worker.hostname})` : ""}`
                  : "No heartbeat received yet"
              }
            >
              {worker.online
                ? worker.currentJobName
                  ? `Worker: running ${worker.currentJobName}`
                  : "Worker: online (idle)"
                : "Worker: offline"}
            </span>
          )}
          <span className="muted" style={{ fontSize: 11.5 }}>
            auto-refresh 5s
          </span>
        </div>
      </PageHeader>

      <div className="content">
        <Toast toast={toast} />

        <div className="card" style={{ marginBottom: 16 }}>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
              gap: 10,
              alignItems: "end",
            }}
          >
            <div>
              <label htmlFor="t-yards">Target yards (optional)</label>
              <input
                id="t-yards"
                className="input mono"
                placeholder="e.g. 855, 12"
                value={targetYards}
                onChange={(e) => setTargetYards(e.target.value)}
                style={{ width: "100%" }}
              />
            </div>
            <div>
              <label htmlFor="t-states">Target states (optional)</label>
              <input
                id="t-states"
                className="input mono"
                placeholder="e.g. CA, TX"
                value={targetStates}
                onChange={(e) => setTargetStates(e.target.value)}
                style={{ width: "100%" }}
              />
            </div>
            <div>
              <label htmlFor="t-maxy">Max yards cap (optional)</label>
              <input
                id="t-maxy"
                className="input mono"
                type="number"
                min={1}
                max={1000}
                placeholder="e.g. 5"
                value={targetMaxYards}
                onChange={(e) => setTargetMaxYards(e.target.value)}
                style={{ width: "100%" }}
              />
            </div>
            <div>
              <label htmlFor="t-shards">Parallel shards (BullMQ)</label>
              <input
                id="t-shards"
                className="input mono"
                type="number"
                min={1}
                max={16}
                placeholder="1 (or 2-16)"
                value={targetShards}
                onChange={(e) => setTargetShards(e.target.value)}
                style={{ width: "100%" }}
              />
            </div>
            <div>
              <label htmlFor="t-lots">On-demand lot refresh</label>
              <div className="row" style={{ gap: 6 }}>
                <input
                  id="t-lots"
                  className="input mono"
                  placeholder="77057916, 67277156"
                  value={refreshLots}
                  onChange={(e) => setRefreshLots(e.target.value)}
                  style={{ flex: 1 }}
                />
                <button
                  type="button"
                  className="btn primary sm"
                  disabled={busy !== null}
                  onClick={() => start("refresh")}
                >
                  Refresh
                </button>
              </div>
            </div>
          </div>
        </div>

        <div className="mb-6 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
          {JOBS.map((j) => {
            const active = runs.find(
              (r) =>
                r.jobName === j.name &&
                (r.status === "queued" || r.status === "running")
            );
            return (
              <div className="card flex flex-col justify-between" key={j.name}>
                <div>
                  <div
                    className="row"
                    style={{ justifyContent: "space-between", marginBottom: 6 }}
                  >
                    <strong style={{ fontSize: 14 }}>{j.label}</strong>
                    <span className={"badge plain " + (j.impact === "heavy" ? "warn" : "neutral")}>
                      {j.impact}
                    </span>
                  </div>
                  <p
                    className="muted"
                    style={{ fontSize: 12.5, margin: "0 0 14px", minHeight: 36 }}
                  >
                    {j.desc}
                  </p>
                </div>

                <div>
                {/* Schedule is set on the Settings page; show it here so a
                    "why did nothing run" question answers itself. */}
                <div className="job-sched">
                  {sched[j.name]?.enabled && sched[j.name]?.cron ? (
                    <>
                      <span className="pill ok">scheduled</span>
                      <code className="mono">{sched[j.name].cron}</code>
                      <span className="faint">
                        {sched[j.name].lastRunAt
                          ? `last ${ago(sched[j.name].lastRunAt)}`
                          : "never run"}
                      </span>
                    </>
                  ) : (
                    <span className="faint">manual only</span>
                  )}
                </div>
                <div className="row">
                  <button
                    className="btn primary sm"
                    disabled={busy !== null || Boolean(active)}
                    onClick={() => start(j.name)}
                  >
                    <IconPlay size={12} />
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
                  {active && (
                    <span className="faint" style={{ fontSize: 11.5 }}>
                      {duration(active.startedAt, null)}
                    </span>
                  )}
                </div>
                </div>
              </div>
            );
          })}
        </div>

        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <h2 className="text-[14px] font-semibold tracking-[-0.015em]">Run History</h2>
            <span className="badge neutral plain">{runs.length}</span>
          </div>
          <span className="font-mono text-[11.5px] text-[var(--fg-faint)]">
            Click any run to stream live logs
          </span>
        </div>

        <div className="tablecard">
          {!loaded ? (
            <div className="space-y-3 p-4">
              {Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="sk w-70" style={{ height: 18 }} />
              ))}
            </div>
          ) : runs.length === 0 ? (
            <EmptyState
              title="No runs yet"
              hint="Start a crawl above. Runs appear here within a few seconds."
            />
          ) : (
            <div>
              {runs.map((r) => {
                const isActive = r.status === "running" || r.status === "queued";
                const dotTone =
                  r.status === "succeeded" || r.status === "completed"
                    ? "ok"
                    : r.status === "failed" || r.status === "cancelled"
                      ? "err"
                      : "warn";
                return (
                  <div
                    key={r.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => setOpenRun(r.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setOpenRun(r.id);
                      }
                    }}
                    className="v-deploy-row clickable"
                  >
                    <div className="flex min-w-0 items-center gap-3.5">
                      <StatusDot tone={dotTone} pulse={isActive} />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[13.5px] font-semibold text-[var(--fg)]">
                            {r.jobName}
                          </span>
                          <span className={"badge " + tone(r.status)}>{r.status}</span>
                          <span className="badge neutral plain mono">{r.trigger}</span>
                        </div>
                        <div className="mt-0.5 truncate font-mono text-[11.5px] text-[var(--fg-faint)]">
                          #{r.id.slice(-8)} · {r.user?.email ?? "system"} · {stamp(r.startedAt)}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-4">
                      <div className="hidden text-right sm:block">
                        <div className="font-mono text-[12.5px] font-medium text-[var(--fg)]">
                          {fmtInt(r.lotsWritten)} lots
                        </div>
                        <div className="font-mono text-[11px] text-[var(--fg-faint)]">
                          {duration(r.startedAt, r.finishedAt)}
                        </div>
                      </div>
                      {isActive && (
                        <button
                          type="button"
                          className="btn danger sm"
                          disabled={busy !== null}
                          onClick={(e) => {
                            e.stopPropagation();
                            void cancel(r.id);
                          }}
                        >
                          Cancel
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          setOpenRun(r.id);
                        }}
                      >
                        <Terminal size={13} />
                        Logs
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <p className="faint" style={{ fontSize: 11.5, marginTop: 14 }}>
          Jobs are executed by the worker process, which needs a Browserless CDP
          endpoint against the same database.
        </p>
      </div>

      {openRun && <RunDrawer id={openRun} onClose={() => setOpenRun(null)} />}
    </>
  );
}

function RunDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const [run, setRun] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [streamed, setStreamed] = useState(false);

  useEffect(() => {
    let alive = true;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let es: EventSource | null = null;

    const loadOnce = () =>
      fetch(`/api/jobs/${id}`)
        .then(async (r) => {
          const d = await r.json();
          if (!r.ok) throw new Error(d.error ?? "Failed");
          if (alive) setRun(d.run);
        })
        .catch((e) => alive && setErr(e.message));

    if (typeof EventSource !== "undefined") {
      es = new EventSource(`/api/jobs/${id}/stream`);
      es.addEventListener("snapshot", (ev) => {
        if (!alive) return;
        try {
          setRun(JSON.parse((ev as MessageEvent).data));
          setStreamed(true);
        } catch {
          /* ignore */
        }
      });
      es.addEventListener("log", (ev) => {
        if (!alive) return;
        try {
          const { chunk } = JSON.parse((ev as MessageEvent).data) as { chunk?: string };
          if (chunk) {
            setRun((prev: any) =>
              prev ? { ...prev, log: (prev.log ?? "") + chunk } : prev
            );
          }
        } catch {
          /* ignore */
        }
      });
      es.onerror = () => {
        // If SSE closes (e.g. completed run or proxy timeout), fall back to a single refresh.
        if (es && es.readyState === EventSource.CLOSED) {
          setStreamed(false);
        }
      };
    } else {
      void loadOnce();
      pollTimer = setInterval(loadOnce, 4000);
    }

    return () => {
      alive = false;
      if (es) es.close();
      if (pollTimer) clearInterval(pollTimer);
    };
  }, [id]);

  const live = run?.status === "running" || run?.status === "queued";

  return (
    <Drawer
      title={run?.jobName ?? "Run"}
      sub={
        run ? (
          <>
            {run.trigger} · started {stamp(run.startedAt)} ·{" "}
            {duration(run.startedAt, run.finishedAt)}
            {live && (streamed ? " (live SSE)" : " (live)")}
          </>
        ) : undefined
      }
      onClose={onClose}
    >
      {err && (
        <div style={{ marginTop: 16 }}>
          <Alert tone="err">{err}</Alert>
        </div>
      )}

      {run && (
        <>
          <div className="section-title">Summary</div>
          <dl className="kv">
            <dt>Status</dt>
            <dd>
              <span className={"badge " + tone(run.status)}>{run.status}</span>
            </dd>
            <dt>Exit code</dt>
            <dd>{run.exitCode ?? "—"}</dd>
            <dt>Lots seen</dt>
            <dd>{fmtInt(run.lotsSeen)}</dd>
            <dt>Lots written</dt>
            <dd>{fmtInt(run.lotsWritten)}</dd>
            <dt>Finished</dt>
            <dd>{stamp(run.finishedAt)}</dd>
            <dt>Message</dt>
            <dd>
              {run.message ? (
                <span className="mono" style={{ fontSize: 12 }}>
                  {run.message}
                </span>
              ) : (
                <span className="faint">—</span>
              )}
            </dd>
          </dl>

          <div className="section-title">Log output</div>
          <pre className="log">{run.log || "No log output yet."}</pre>
        </>
      )}
    </Drawer>
  );
}
