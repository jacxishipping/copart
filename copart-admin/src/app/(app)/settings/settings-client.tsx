"use client";

import { useCallback, useEffect, useState } from "react";
import { Bell, CalendarClock, Globe, SlidersHorizontal } from "lucide-react";
import { GeistSwitch } from "@/components/geist/controls";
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

type SettingsSection = "crawl" | "network" | "delivery" | "schedules";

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

const SECTIONS: { id: SettingsSection; label: string; icon: typeof SlidersHorizontal }[] = [
  { id: "crawl", label: "Crawl & Throttling", icon: SlidersHorizontal },
  { id: "network", label: "Browser & Proxies", icon: Globe },
  { id: "delivery", label: "Webhooks & Alerts", icon: Bell },
  { id: "schedules", label: "Cron Schedules", icon: CalendarClock },
];

export default function SettingsClient({
  isAdmin,
  jobDefs,
}: {
  isAdmin: boolean;
  jobDefs: { name: string; label: string }[];
}) {
  const [section, setSection] = useState<SettingsSection>("crawl");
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
        sub="Scraper concurrency, proxy rotation, remote Chromium, alerts, and UTC schedules"
      />

      <div className="content">
        {!isAdmin && (
          <div className="mb-5">
            <Alert tone="ok">
              You have read-only access to settings. Contact an admin to apply changes.
            </Alert>
          </div>
        )}

        <div className="v-settings-grid">
          {/* Vercel-style Sticky Left Category Nav */}
          <aside className="v-settings-nav" aria-label="Settings categories">
            {SECTIONS.map((s) => {
              const Icon = s.icon;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setSection(s.id)}
                  className={`v-settings-link${section === s.id ? " active" : ""}`}
                >
                  <Icon size={15} strokeWidth={1.65} />
                  {s.label}
                </button>
              );
            })}
          </aside>

          {/* Right Stacked Vercel Settings Cards */}
          <div className="min-w-0 space-y-5">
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
                {section === "crawl" && (
                  <section className="card">
                    <h2 className="card-title">Crawl &amp; Throttling</h2>
                    <p className="card-sub">
                      Concurrency, request jitter, and incremental deduplication written to the worker run config.
                    </p>

                    <div className="formgrid">
                      {NUM_FIELDS.map((f) => (
                        <label key={f.key} className="field">
                          <span className="field-label">{f.label}</span>
                          <input
                            className="mono"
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
                    </div>

                    <div className="mt-3 space-y-2.5">
                      <div className="flex items-center justify-between gap-4 rounded-lg border border-[var(--line)] bg-[var(--bg)] px-4 py-3">
                        <div>
                          <div className="text-[13px] font-medium text-[var(--fg)]">
                            Skip already-fetched lots (except enrichment)
                          </div>
                          <div className="mt-0.5 text-[12px] text-[var(--fg-faint)]">
                            During catalog crawls, skip lots already stored in Postgres/SQLite and fast-skip fully crawled yards. Enrichment still runs on un-enriched lots.
                          </div>
                        </div>
                        <GeistSwitch
                          checked={skipExistingLots}
                          disabled={!isAdmin}
                          onCheckedChange={setSkipExistingLots}
                          aria-label="Skip already-fetched lots"
                        />
                      </div>

                      <div className="flex items-center justify-between gap-4 rounded-lg border border-[var(--line)] bg-[var(--bg)] px-4 py-3">
                        <div>
                          <div className="text-[13px] font-medium text-[var(--fg)]">
                            Download lot images to local worker disk
                          </div>
                          <div className="mt-0.5 text-[12px] text-[var(--fg-faint)]">
                            Large — several GB on a full crawl. Prefer Cloudflare R2 archiving instead.
                          </div>
                        </div>
                        <GeistSwitch
                          checked={imageDownload}
                          disabled={!isAdmin}
                          onCheckedChange={setImageDownload}
                          aria-label="Download lot images"
                        />
                      </div>
                    </div>

                    <div className="v-card-footer">
                      <span>Applied automatically on the next worker job run.</span>
                      <button
                        type="button"
                        className="btn primary sm"
                        onClick={() => void saveSettings()}
                        disabled={!isAdmin || savingSettings}
                      >
                        <IconCheck size={14} />
                        {savingSettings ? "Saving…" : "Save"}
                      </button>
                    </div>
                  </section>
                )}

                {section === "network" && (
                  <section className="card">
                    <h2 className="card-title">Browser &amp; Proxies</h2>
                    <p className="card-sub">
                      Configure rotating ISP/residential proxies or a remote Browserless CDP endpoint.
                    </p>

                    <div className="space-y-4">
                      <label className="field">
                        <span className="field-label">Primary Proxy URL</span>
                        <div className="row" style={{ gap: 8 }}>
                          <input
                            className="mono"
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
                            className="btn sm"
                            onClick={() => void testProxy()}
                            disabled={checkingProxy}
                          >
                            {checkingProxy ? "Checking…" : "Test proxy"}
                          </button>
                        </div>
                        <span className="field-hint">
                          Leave blank to use the rotating Proxy Pool below or direct connection.
                        </span>
                        {proxyCheck && (
                          <div className="row mt-2" style={{ gap: 8 }}>
                            <span
                              className={`badge ${
                                proxyCheck.ok
                                  ? "good"
                                  : proxyCheck.configured
                                    ? "bad"
                                    : "warn"
                              }`}
                            >
                              {proxyCheck.ok
                                ? "Connected"
                                : proxyCheck.configured
                                  ? "Failed"
                                  : "Not configured"}
                            </span>
                            <span className="muted text-[12px]">
                              {proxyCheck.ok
                                ? `${proxyCheck.exitIp ? `Exit IP ${proxyCheck.exitIp} · ` : ""}${proxyCheck.latencyMs ?? 0} ms (${proxyCheck.proxy})`
                                : proxyCheck.error}
                            </span>
                          </div>
                        )}
                      </label>

                      <label className="field">
                        <span className="field-label">Rotating Proxy Pool (one URL per line)</span>
                        <textarea
                          className="mono"
                          rows={5}
                          placeholder={"http://user:pass@res1.example.com:8000\nhttp://user:pass@res2.example.com:8000"}
                          value={vals.proxyPool ?? ""}
                          disabled={!isAdmin}
                          onChange={(e) =>
                            setVals((c) => ({ ...c, proxyPool: e.target.value }))
                          }
                          style={{ width: "100%", fontSize: 12.5 }}
                        />
                        <span className="field-hint">
                          Sharded BullMQ workers rotate across this pool automatically and fail over on blocks.
                        </span>
                      </label>

                      <label className="field">
                        <span className="field-label">Browserless / Remote CDP URL</span>
                        <div className="row" style={{ gap: 8 }}>
                          <input
                            className="mono"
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
                            className="btn sm"
                            onClick={() => void testBrowserless()}
                            disabled={checkingBrowserless}
                          >
                            {checkingBrowserless ? "Checking…" : "Test connection"}
                          </button>
                        </div>
                        <span className="field-hint">
                          Remote Chromium endpoint. Leave blank to run local Patchright/Chromium in the Docker worker.
                        </span>
                        {browserlessCheck && (
                          <div className="row mt-2" style={{ gap: 8 }}>
                            <span
                              className={`badge ${
                                browserlessCheck.ok
                                  ? "good"
                                  : browserlessCheck.configured
                                    ? "bad"
                                    : "warn"
                              }`}
                            >
                              {browserlessCheck.ok
                                ? "Connected"
                                : browserlessCheck.configured
                                  ? "Failed"
                                  : "Not configured"}
                            </span>
                            <span className="muted text-[12px]">
                              {browserlessCheck.ok
                                ? `${browserlessCheck.browserVersion ?? "Chromium"} · ${browserlessCheck.latencyMs ?? 0} ms (${browserlessCheck.endpoint})`
                                : browserlessCheck.error}
                            </span>
                          </div>
                        )}
                      </label>
                    </div>

                    <div className="v-card-footer">
                      <span>Credentials are stored securely and masked in logs.</span>
                      <button
                        type="button"
                        className="btn primary sm"
                        onClick={() => void saveSettings()}
                        disabled={!isAdmin || savingSettings}
                      >
                        <IconCheck size={14} />
                        {savingSettings ? "Saving…" : "Save"}
                      </button>
                    </div>
                  </section>
                )}

                {section === "delivery" && <DeliveryTargets />}

                {section === "schedules" && (
                  <section className="card">
                    <h2 className="card-title">Cron Schedules</h2>
                    <p className="card-sub">
                      Five-field cron expressions in UTC. Evaluated every minute by the worker.
                    </p>

                    {jobs === null || jobs.length === 0 ? (
                      <p className="faint text-[13px]">No jobs registered yet.</p>
                    ) : (
                      <div className="tablecard">
                        <div className="tablescroll">
                          <table>
                            <thead>
                              <tr>
                                <th>Job</th>
                                <th style={{ width: "200px" }}>Cron (UTC)</th>
                                <th style={{ width: "110px" }}>Enabled</th>
                                <th style={{ width: "150px" }}>Last run</th>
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
                                      className="mono"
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
                                    <div className="flex items-center gap-2.5">
                                      <GeistSwitch
                                        checked={j.enabled}
                                        disabled={!isAdmin || savingJob === j.name}
                                        onCheckedChange={(checked) =>
                                          void saveJob(j, { enabled: checked })
                                        }
                                        aria-label={`Enable ${j.label} schedule`}
                                      />
                                      <span className="font-mono text-[12px] text-[var(--fg-muted)]">
                                        {j.enabled ? "On" : "Off"}
                                      </span>
                                    </div>
                                  </td>
                                  <td className="faint text-[12px]">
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
                )}
              </>
            )}
          </div>
        </div>
      </div>
      <Toast toast={toast} />
    </>
  );
}
