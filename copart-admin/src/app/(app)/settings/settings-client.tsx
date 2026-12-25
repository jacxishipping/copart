"use client";

import { useCallback, useEffect, useState } from "react";
import { PageHeader } from "@/components/shell";
import { Alert, Toast, useToast } from "@/components/ui";
import { IconCheck } from "@/components/icons";
import { DeliveryTargets } from "./delivery-targets";

type Job = {
  name: string;
  label: string;
  enabled: boolean;
  cron: string | null;
  lastRunAt: string | null;
};

const NUM_FIELDS = [
  {
    key: "requestDelayMin",
    label: "Request delay — min (s)",
    hint: "Lower bound of the jitter between page requests.",
  },
  {
    key: "requestDelayMax",
    label: "Request delay — max (s)",
    hint: "Upper bound. Should be above the minimum.",
  },
  {
    key: "maxLotWorkers",
    label: "Lot workers",
    hint: "Concurrent lot-page fetches during a catalog crawl.",
  },
  {
    key: "enrichWorkers",
    label: "Enrichment workers",
    hint: "Concurrent detail fetches during enrichment.",
  },
  {
    key: "enrichMaxLots",
    label: "Enrichment budget",
    hint: "Lots enriched per run. Enrichment is resumable.",
  },
] as const;

export default function SettingsClient({
  isAdmin,
  jobDefs,
}: {
  isAdmin: boolean;
  jobDefs: { name: string; label: string }[];
}) {
  const [vals, setVals] = useState<Record<string, string>>({});
  const [imageDownload, setImageDownload] = useState(false);
  const [skipExistingLots, setSkipExistingLots] = useState(true);
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);
  const [savingJob, setSavingJob] = useState<string | null>(null);
  const [checkingBrowserless, setCheckingBrowserless] = useState(false);
  const [browserlessCheck, setBrowserlessCheck] = useState<{
    ok: boolean;
    configured: boolean;
    endpoint?: string;
    latencyMs?: number;
    browserVersion?: string;
    error?: string;
  } | null>(null);
  const [checkingProxy, setCheckingProxy] = useState(false);
  const [proxyCheck, setProxyCheck] = useState<{
    ok: boolean;
    configured: boolean;
    proxy?: string;
    latencyMs?: number;
    exitIp?: string | null;
    error?: string;
  } | null>(null);
  const { toast, show } = useToast();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [sr, jr] = await Promise.all([
        fetch("/api/settings", { cache: "no-store" }),
        fetch("/api/jobs", { cache: "no-store" }),
      ]);
      const sj = await sr.json();
      if (!sr.ok) throw new Error(sj.error ?? "Could not load settings");
      const s = sj.settings ?? {};
      const next: Record<string, string> = {};
      for (const f of NUM_FIELDS) next[f.key] = s[f.key] === undefined ? "" : String(s[f.key]);
      next.browserlessUrl = s.browserlessUrl ? String(s.browserlessUrl) : "";
      next.proxyUrl = s.proxyUrl ? String(s.proxyUrl) : "";
      next.proxyPool = Array.isArray(s.proxyPool)
        ? s.proxyPool.join("\n")
        : s.proxyPool
          ? String(s.proxyPool)
          : "";
      setVals(next);
      setImageDownload(Boolean(s.imageDownload));
      setSkipExistingLots(s.skipExistingLots === undefined ? true : Boolean(s.skipExistingLots));

      const jj = await jr.json();
      if (jr.ok) {
        // Start from every known job, then overlay whatever the DB has, so a
        // job that has never run still appears with an empty schedule.
        const byName = new Map<string, Job>();
        for (const d of jobDefs) {
          byName.set(d.name, {
            name: d.name,
            label: d.label,
            enabled: false,
            cron: null,
            lastRunAt: null,
          });
        }
        for (const j of jj.jobs ?? []) {
          byName.set(j.name, {
            name: j.name,
            label: byName.get(j.name)?.label ?? j.name,
            enabled: Boolean(j.enabled),
            cron: j.cron ?? null,
            lastRunAt: j.lastRunAt ?? null,
          });
        }
        setJobs([...byName.values()]);
      }
    } catch (e) {
      show("err", e instanceof Error ? e.message : "error");
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- show() is a fresh
    // closure every render; depending on it would reload in an endless loop.
  }, [jobDefs]);

  useEffect(() => {
    void load();
  }, [load]);

  async function saveSettings() {
    const dMin = vals.requestDelayMin?.trim();
    const dMax = vals.requestDelayMax?.trim();
    if (dMin && dMax && Number(dMax) < Number(dMin)) {
      show("err", `Request delay max (${dMax}s) must be >= min (${dMin}s).`);
      return;
    }

    setSavingSettings(true);
    try {
      const payload: Record<string, unknown> = { imageDownload, skipExistingLots };
      const clearableStrings = new Set(["browserlessUrl", "proxyUrl", "proxyPool"]);
      for (const [k, v] of Object.entries(vals)) {
        if (v.trim() === "") {
          if (clearableStrings.has(k)) payload[k] = "";
          continue;
        }
        payload[k] = NUM_FIELDS.some((f) => f.key === k) ? Number(v) : v.trim();
      }
      const r = await fetch("/api/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "Could not save");
      show("ok", `Saved ${j.updated?.length ?? 0} setting(s)`);
    } catch (e) {
      show("err", e instanceof Error ? e.message : "error");
    } finally {
      setSavingSettings(false);
    }
  }

  async function testBrowserless() {
    setCheckingBrowserless(true);
    setBrowserlessCheck(null);
    try {
      const r = await fetch("/api/settings/browserless-check", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: vals.browserlessUrl ?? "" }),
      });
      const j = await r.json();
      setBrowserlessCheck(j);
      if (j.ok) {
        show("ok", `Browserless connected (${j.browserVersion ?? "Chromium"}, ${j.latencyMs} ms)`);
      } else {
        show("err", j.error ?? "Browserless connection failed");
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Request failed";
      setBrowserlessCheck({ ok: false, configured: true, error: msg });
      show("err", msg);
    } finally {
      setCheckingBrowserless(false);
    }
  }

  async function testProxy() {
    setCheckingProxy(true);
    setProxyCheck(null);
    try {
      const firstPool = (vals.proxyPool ?? "")
        .split(/[\r\n,]+/)
        .map((s) => s.trim())
        .find(Boolean);
      const targetUrl = (vals.proxyUrl ?? "").trim() || firstPool || "";
      const r = await fetch("/api/settings/proxy-check", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: targetUrl }),
      });
      const j = await r.json();
      setProxyCheck(j);
      if (j.ok) {
        show(
          "ok",
          `Proxy connected${j.exitIp ? ` (exit IP ${j.exitIp})` : ""}, ${j.latencyMs} ms`
        );
      } else {
        show("err", j.error ?? "Proxy connection failed");
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Request failed";
      setProxyCheck({ ok: false, configured: true, error: msg });
      show("err", msg);
    } finally {
      setCheckingProxy(false);
    }
  }

  async function saveJob(job: Job, patch: Partial<Job>) {
    const merged = { ...job, ...patch };
    setSavingJob(job.name);
    try {
      const r = await fetch("/api/settings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          job: merged.name,
          cron: merged.cron ?? "",
          enabled: merged.enabled,
        }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "Could not save schedule");
      setJobs((cur) =>
        (cur ?? []).map((x) =>
          x.name === merged.name ? { ...x, cron: j.job.cron, enabled: j.job.enabled } : x
        )
      );
      show("ok", `${job.label}: ${j.job.enabled ? "scheduled" : "paused"}`);
    } catch (e) {
      show("err", e instanceof Error ? e.message : "error");
    } finally {
      setSavingJob(null);
    }
  }

  return (
    <>
      <PageHeader
        title="Settings"
        sub="Throttling, enrichment budget, and job schedules — applied on the next run"
      />

      <div className="content">
        {!isAdmin && (
          <Alert tone="ok">
            You can view these settings but only an admin can change them.
          </Alert>
        )}

        {loading ? (
          <div className="card" aria-busy="true">
            <div className="stack">
              {Array.from({ length: 5 }).map((_, i) => (
                <span key={i} className="sk w-70" style={{ height: 14 }} />
              ))}
            </div>
          </div>
        ) : (
          <>
            <section className="card">
              <h2 className="card-title">Scraper</h2>
              <p className="card-sub">
                Written to the run config the worker generates before each job.
              </p>

              <div className="formgrid">
                {NUM_FIELDS.map((f) => (
                  <label key={f.key} className="field">
                    <span className="field-label">{f.label}</span>
                    <input
                      className="input"
                      inputMode="decimal"
                      value={vals[f.key] ?? ""}
                      disabled={!isAdmin}
                      onChange={(e) =>
                        setVals((c) => ({ ...c, [f.key]: e.target.value }))
                      }
                    />
                    <span className="field-hint">{f.hint}</span>
                  </label>
                ))}

                <label className="field">
                  <span className="field-label">Proxy URL</span>
                  <div className="row" style={{ gap: 8 }}>
                    <input
                      className="input"
                      style={{ flex: 1 }}
                      placeholder="http://user:pass@host:port"
                      value={vals.proxyUrl ?? ""}
                      disabled={!isAdmin}
                      onChange={(e) => {
                        setProxyCheck(null);
                        setVals((c) => ({ ...c, proxyUrl: e.target.value }));
                      }}
                    />
                    <button
                      type="button"
                      className="btn ghost sm"
                      onClick={() => void testProxy()}
                      disabled={checkingProxy}
                    >
                      {checkingProxy ? "Checking…" : "Test proxy"}
                    </button>
                  </div>
                  <span className="field-hint">
                    Leave blank to use the direct connection (or Proxy Pool below).
                  </span>
                  {proxyCheck && (
                    <div
                      className="row"
                      style={{ gap: 8, marginTop: 6, flexWrap: "wrap", alignItems: "center" }}
                    >
                      <span
                        className={`badge ${
                          proxyCheck.ok
                            ? "ok"
                            : proxyCheck.configured
                              ? "err"
                              : "warn"
                        }`}
                      >
                        {proxyCheck.ok
                          ? "Connected"
                          : proxyCheck.configured
                            ? "Failed"
                            : "Not configured"}
                      </span>
                      <span className="muted" style={{ fontSize: 12 }}>
                        {proxyCheck.ok
                          ? `${proxyCheck.exitIp ? `Exit IP ${proxyCheck.exitIp} · ` : ""}${proxyCheck.latencyMs ?? 0} ms (${proxyCheck.proxy})`
                          : proxyCheck.error}
                      </span>
                    </div>
                  )}
                </label>

                <label className="field" style={{ gridColumn: "1 / -1" }}>
                  <span className="field-label">Proxy pool (one URL per line)</span>
                  <textarea
                    className="input mono"
                    rows={3}
                    placeholder={"http://user:pass@res1.example.com:8000\nhttp://user:pass@res2.example.com:8000"}
                    value={vals.proxyPool ?? ""}
                    disabled={!isAdmin}
                    onChange={(e) =>
                      setVals((c) => ({ ...c, proxyPool: e.target.value }))
                    }
                    style={{ width: "100%", fontSize: 12.5, padding: 8 }}
                  />
                  <span className="field-hint">
                    Optional rotating proxy list for large crawls. The worker rotates automatically across entries.
                  </span>
                </label>

                <label className="field">
                  <span className="field-label">Browserless URL</span>
                  <div className="row" style={{ gap: 8 }}>
                    <input
                      className="input"
                      style={{ flex: 1 }}
                      placeholder="wss://chrome.browserless.io?token=…"
                      value={vals.browserlessUrl ?? ""}
                      disabled={!isAdmin}
                      onChange={(e) => {
                        setBrowserlessCheck(null);
                        setVals((c) => ({ ...c, browserlessUrl: e.target.value }));
                      }}
                    />
                    <button
                      type="button"
                      className="btn ghost sm"
                      onClick={() => void testBrowserless()}
                      disabled={checkingBrowserless}
                    >
                      {checkingBrowserless ? "Checking…" : "Test connection"}
                    </button>
                  </div>
                  <span className="field-hint">
                    Remote Chromium endpoint for the scraper. Leave blank to test saved/env URL or use local Chromium.
                  </span>
                  {browserlessCheck && (
                    <div
                      className="row"
                      style={{ gap: 8, marginTop: 6, flexWrap: "wrap", alignItems: "center" }}
                    >
                      <span
                        className={`badge ${
                          browserlessCheck.ok
                            ? "ok"
                            : browserlessCheck.configured
                              ? "err"
                              : "warn"
                        }`}
                      >
                        {browserlessCheck.ok
                          ? "Connected"
                          : browserlessCheck.configured
                            ? "Failed"
                            : "Not configured"}
                      </span>
                      <span className="muted" style={{ fontSize: 12 }}>
                        {browserlessCheck.ok
                          ? `${browserlessCheck.browserVersion ?? "Chromium"} · ${browserlessCheck.latencyMs ?? 0} ms (${browserlessCheck.endpoint})`
                          : browserlessCheck.error}
                      </span>
                    </div>
                  )}
                </label>
              </div>

              <label className="checkrow">
                <input
                  type="checkbox"
                  checked={skipExistingLots}
                  disabled={!isAdmin}
                  onChange={(e) => setSkipExistingLots(e.target.checked)}
                />
                <span>
                  Skip already-fetched lots (except enrichment)
                  <em className="field-hint">
                    During catalog crawls, skip lots already stored in Postgres/SQLite and fast-skip fully crawled yards. Enrichment still runs on un-enriched lots.
                  </em>
                </span>
              </label>

              <label className="checkrow">
                <input
                  type="checkbox"
                  checked={imageDownload}
                  disabled={!isAdmin}
                  onChange={(e) => setImageDownload(e.target.checked)}
                />
                <span>
                  Download lot images
                  <em className="field-hint">
                    Stores images on disk. Large — several GB on a full crawl.
                  </em>
                </span>
              </label>

              <div className="actions">
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => void saveSettings()}
                  disabled={!isAdmin || savingSettings}
                >
                  <IconCheck size={15} />
                  {savingSettings ? "Saving…" : "Save settings"}
                </button>
              </div>
            </section>

            <DeliveryTargets />

            <section className="card">
              <h2 className="card-title">Schedule</h2>
              <p className="card-sub">
                Five-field cron in UTC. The worker evaluates these every minute.
              </p>

              {jobs === null || jobs.length === 0 ? (
                <p className="faint">No jobs registered yet.</p>
              ) : (
                <div className="tablecard">
                  <div className="tablescroll">
                    <table>
                      <thead>
                        <tr>
                          <th>Job</th>
                          <th style={{ width: "200px" }}>Cron (UTC)</th>
                          <th style={{ width: "110px" }}>Enabled</th>
                          <th style={{ width: "140px" }}>Last run</th>
                        </tr>
                      </thead>
                      <tbody>
                        {jobs.map((j) => (
                          <tr key={j.name}>
                            <td>
                              <div className="cellmain">{j.label}</div>
                              <div className="cellsub mono">{j.name}</div>
                            </td>
                            <td>
                              <input
                                className="input mono"
                                placeholder="0 */6 * * *"
                                value={j.cron ?? ""}
                                disabled={!isAdmin || savingJob === j.name}
                                onChange={(e) =>
                                  setJobs((cur) =>
                                    (cur ?? []).map((x) =>
                                      x.name === j.name
                                        ? { ...x, cron: e.target.value }
                                        : x
                                    )
                                  )
                                }
                                onBlur={() => void saveJob(j, {})}
                              />
                            </td>
                            <td>
                              <label className="switch">
                                <input
                                  type="checkbox"
                                  checked={j.enabled}
                                  disabled={!isAdmin || savingJob === j.name}
                                  onChange={(e) =>
                                    void saveJob(j, { enabled: e.target.checked })
                                  }
                                />
                                <span>{j.enabled ? "On" : "Off"}</span>
                              </label>
                            </td>
                            <td className="faint">
                              {j.lastRunAt ? new Date(j.lastRunAt).toLocaleString() : "never"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </section>
          </>
        )}
      </div>
      <Toast toast={toast} />
    </>
  );
}
