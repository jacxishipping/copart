"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  CheckCircle2,
  CloudUpload,
  RefreshCw,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Alert } from "@/components/ui";
import { money } from "@/lib/format";

export type InspectorTab = "overview" | "ai" | "fees" | "comps" | "vin";

export function LotQuickActions({
  lotNumber,
  archivedCount,
  onArchived,
}: {
  lotNumber: string;
  archivedCount: number;
  onArchived?: (urls: string[]) => void;
}) {
  const [archiving, setArchiving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  async function archiveToR2() {
    setArchiving(true);
    try {
      const r = await fetch(`/api/v1/lots/${encodeURIComponent(lotNumber)}/archive-images`, {
        method: "POST",
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error?.message ?? "Archive failed");
      const urls = j.data?.archivedUrls ?? [];
      toast.success(`Archived ${j.data?.uploadedCount ?? urls.length} photo(s) to Cloudflare R2`);
      onArchived?.(urls);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Archive failed");
    } finally {
      setArchiving(false);
    }
  }

  async function refreshLive() {
    setRefreshing(true);
    try {
      const r = await fetch(`/api/v1/lots/${encodeURIComponent(lotNumber)}/refresh`, {
        method: "POST",
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error?.message ?? "Refresh failed");
      toast.success(`Live refresh queued (${j.data?.runId?.slice(-8) ?? "worker"})`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Refresh failed");
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className="btn sm"
        onClick={() => void archiveToR2()}
        disabled={archiving}
        title="Permanently archive lot photos to Cloudflare R2 CDN"
      >
        <CloudUpload size={13.5} />
        {archiving ? "Archiving…" : archivedCount > 0 ? `R2 (${archivedCount})` : "Archive to R2"}
      </button>
      <button
        type="button"
        className="btn sm"
        onClick={() => void refreshLive()}
        disabled={refreshing}
        title="Queue an on-demand live Copart refresh on the worker"
      >
        <RefreshCw size={13.5} className={refreshing ? "animate-spin" : ""} />
        {refreshing ? "Queueing…" : "Live refresh"}
      </button>
    </>
  );
}

export function AiAnalysisPanel({
  lotNumber,
  defaultBid,
}: {
  lotNumber: string;
  defaultBid: number;
}) {
  const [shipping, setShipping] = useState("650");
  const [targetMargin, setTargetMargin] = useState("25");
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [res, setRes] = useState<any>(null);

  async function run(useVision: boolean) {
    setLoading(true);
    setErr(null);
    try {
      const r = await fetch(`/api/v1/lots/${encodeURIComponent(lotNumber)}/analyze`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          bid: defaultBid || undefined,
          shipping: Number(shipping) || 0,
          targetMarginPct: Number(targetMargin) || 25,
          useVision,
        }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error?.message ?? "Analysis failed");
      setRes(j.data);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setRes(null);
    void run(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lotNumber]);

  const verdictTone =
    res?.verdict === "BUY" ? "good" : res?.verdict === "PASS" ? "bad" : "warn";

  return (
    <div style={{ marginTop: 16 }} className="stack">
      <div className="row" style={{ gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
        <label className="field" style={{ flex: 1, minWidth: 110, marginBottom: 0 }}>
          <span className="field-label">Shipping ($)</span>
          <input
            className="mono"
            type="number"
            value={shipping}
            onChange={(e) => setShipping(e.target.value)}
          />
        </label>
        <label className="field" style={{ flex: 1, minWidth: 110, marginBottom: 0 }}>
          <span className="field-label">Target margin (%)</span>
          <input
            className="mono"
            type="number"
            value={targetMargin}
            onChange={(e) => setTargetMargin(e.target.value)}
          />
        </label>
        <button
          type="button"
          className="btn primary"
          disabled={loading}
          onClick={() => void run(true)}
        >
          <Sparkles size={13.5} />
          {loading ? "Analyzing…" : "Re-run Vision"}
        </button>
      </div>

      {err && <Alert tone="err">{err}</Alert>}

      {loading && !res && (
        <div className="verdict-card">
          <div className="flex items-center gap-2 text-[13px] text-[var(--fg-muted)]">
            <Sparkles size={14} className="animate-pulse" />
            Inspecting vehicle metadata &amp; photos with Gemini Vision…
          </div>
        </div>
      )}

      {res && (
        <div className="verdict-card">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <span className={`badge ${verdictTone}`} style={{ fontSize: 12, padding: "3px 10px" }}>
                {res.verdict}
              </span>
              <span className="num text-[15px] font-semibold tracking-[-0.02em]">
                Score {res.score}/100
              </span>
            </div>
            <span className="badge neutral mono">{res.mode}</span>
          </div>

          {res.visionFindings?.summary && (
            <p className="m-0 text-[13px] leading-relaxed text-[var(--fg)]">
              {res.visionFindings.summary}
            </p>
          )}

          {res.visionFindings && (
            <div className="flex flex-wrap gap-1.5">
              <span className="badge neutral">Airbags: {res.visionFindings.airbagsDeployed}</span>
              <span className="badge neutral">Structure: {res.visionFindings.structuralRisk}</span>
              <span className="badge neutral">Flood: {res.visionFindings.floodIndicators}</span>
              <span className="badge neutral">{res.visionFindings.imagesAnalyzed} photo(s)</span>
            </div>
          )}

          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-md border border-[var(--line)] bg-[var(--surface-1)] p-3">
              <div className="text-[11px] text-[var(--fg-faint)]">Est. repair</div>
              <div className="num mt-0.5 text-[15px] font-semibold">
                {money(res.repairEstimate?.mid)}
              </div>
              <div className="num text-[11px] text-[var(--fg-muted)]">
                {money(res.repairEstimate?.low)} – {money(res.repairEstimate?.high)}
              </div>
            </div>
            <div className="rounded-md border border-[var(--line)] bg-[var(--surface-1)] p-3">
              <div className="text-[11px] text-[var(--fg-faint)]">Max safe bid</div>
              <div className="num mt-0.5 text-[15px] font-semibold">
                {money(res.costSummary?.maxSafeBid)}
              </div>
              <div className="num text-[11px] text-[var(--fg-muted)]">
                all-in {money(res.costSummary?.allInWithMidRepair)}
              </div>
            </div>
            <div className="rounded-md border border-[var(--line)] bg-[var(--surface-1)] p-3">
              <div className="text-[11px] text-[var(--fg-faint)]">Proj. profit</div>
              <div className="num mt-0.5 text-[15px] font-semibold text-[var(--good)]">
                {money(res.costSummary?.projectedProfitMid)}
              </div>
              <div className="num text-[11px] text-[var(--fg-muted)]">
                {res.costSummary?.projectedMarginPct !== null
                  ? `${res.costSummary.projectedMarginPct}% margin`
                  : "—"}
              </div>
            </div>
          </div>

          {res.riskFlags?.length > 0 && (
            <div className="stack" style={{ gap: 6 }}>
              <div className="section-title" style={{ marginTop: 4, marginBottom: 2 }}>
                Risk flags
              </div>
              {res.riskFlags.map((rf: any, i: number) => (
                <div key={i} className="risk-row">
                  <span
                    className={`badge ${
                      rf.severity === "high"
                        ? "bad"
                        : rf.severity === "medium"
                          ? "warn"
                          : "neutral"
                    }`}
                  >
                    {rf.severity}
                  </span>
                  <span className="text-[12.5px]">{rf.message}</span>
                </div>
              ))}
            </div>
          )}

          {res.positives?.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {res.positives.map((p: string, i: number) => (
                <span key={i} className="badge good">
                  <CheckCircle2 size={11} />
                  {p}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function FeeCalculatorPanel({
  lotNumber,
  initialBid,
}: {
  lotNumber: string;
  initialBid: number;
}) {
  const [bid, setBid] = useState(String(initialBid || 2500));
  const [shipping, setShipping] = useState("650");
  const [est, setEst] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const t = setTimeout(async () => {
      try {
        const qs = new URLSearchParams();
        if (bid) qs.set("bid", bid);
        if (shipping) qs.set("shipping", shipping);
        const r = await fetch(
          `/api/v1/lots/${encodeURIComponent(lotNumber)}/estimate?${qs.toString()}`
        );
        const j = await r.json();
        if (!r.ok) throw new Error(j.error?.message ?? "Estimate failed");
        if (alive) {
          setEst(j.data?.estimate ?? j.data);
          setErr(null);
        }
      } catch (e) {
        if (alive) setErr(e instanceof Error ? e.message : "Failed");
      }
    }, 180);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [lotNumber, bid, shipping]);

  return (
    <div style={{ marginTop: 16 }} className="stack">
      <div className="grid grid-cols-2 gap-3">
        <label className="field" style={{ marginBottom: 0 }}>
          <span className="field-label">Your bid ($)</span>
          <input
            className="mono"
            type="number"
            min={0}
            step={100}
            value={bid}
            onChange={(e) => setBid(e.target.value)}
          />
        </label>
        <label className="field" style={{ marginBottom: 0 }}>
          <span className="field-label">Shipping ($)</span>
          <input
            className="mono"
            type="number"
            min={0}
            step={50}
            value={shipping}
            onChange={(e) => setShipping(e.target.value)}
          />
        </label>
      </div>
      {err && <Alert tone="err">{err}</Alert>}
      {est && (
        <div className="rounded-lg border border-[var(--line)] bg-[var(--bg)] p-4">
          <dl className="kv">
            <dt>Hammer bid</dt>
            <dd className="num">{money(est.bid)}</dd>
            <dt>Copart buyer fee</dt>
            <dd className="num">{money(est.buyerFee)}</dd>
            <dt>Virtual bid fee</dt>
            <dd className="num">{money(est.virtualBidFee)}</dd>
            <dt>Gate + Env + Title</dt>
            <dd className="num">
              {money((est.gateFee ?? 0) + (est.environmentalFee ?? 0) + (est.titleFee ?? 0))}
            </dd>
            <dt>Total Copart fees</dt>
            <dd className="num font-semibold">{money(est.totalCopartFees)}</dd>
            <dt>Shipping</dt>
            <dd className="num">{money(est.shipping)}</dd>
            <dt>Total out-the-door</dt>
            <dd className="num text-[15px] font-semibold text-[var(--fg)]">
              {money(est.totalOutTheDoor)}
            </dd>
            <dt>Est. equity vs retail</dt>
            <dd
              className="num font-semibold"
              style={{ color: (est.estimatedEquity ?? 0) > 0 ? "var(--good)" : "var(--bad)" }}
            >
              {money(est.estimatedEquity)}{" "}
              {est.discountPct !== null ? `(${est.discountPct}% off)` : ""}
            </dd>
            <dt>Recommended max bid</dt>
            <dd className="num">{money(est.recommendedMaxBid)}</dd>
          </dl>
        </div>
      )}
    </div>
  );
}

export function MarketCompsPanel({
  make,
  model,
  year,
}: {
  make?: string | null;
  model?: string | null;
  year?: string | null;
}) {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!make || !model) return;
    let alive = true;
    setLoading(true);
    const qs = new URLSearchParams({ make, model, limit: "8" });
    if (year) qs.set("year", year);
    fetch(`/api/v1/market/comps?${qs.toString()}`)
      .then((r) => r.json())
      .then((j) => alive && setData(j.data))
      .catch(() => {})
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [make, model, year]);

  if (!make || !model) {
    return <p className="muted mt-4 text-[13px]">Make and model required for comps.</p>;
  }
  if (loading) return <p className="muted mt-4 text-[13px]">Loading market comparables…</p>;
  if (!data) return null;

  const s = data.stats ?? {};
  const bench = [
    { label: "P25", value: s.p25CurrentBid ?? 0 },
    { label: "Median", value: s.medianCurrentBid ?? 0 },
    { label: "P75", value: s.p75CurrentBid ?? 0 },
    ...(s.avgSoldPrice ? [{ label: "Avg Sold", value: s.avgSoldPrice }] : []),
    ...(s.avgRetailValue ? [{ label: "Retail", value: s.avgRetailValue }] : []),
  ].filter((b) => b.value > 0);

  return (
    <div style={{ marginTop: 16 }} className="stack">
      <div className="grid grid-cols-3 gap-2">
        <div className="rounded-md border border-[var(--line)] bg-[var(--bg)] p-3">
          <div className="text-[11px] text-[var(--fg-faint)]">P25 bid</div>
          <div className="num mt-0.5 text-[15px] font-semibold">{money(s.p25CurrentBid)}</div>
        </div>
        <div className="rounded-md border border-[var(--line)] bg-[var(--bg)] p-3">
          <div className="text-[11px] text-[var(--fg-faint)]">Median bid</div>
          <div className="num mt-0.5 text-[15px] font-semibold">{money(s.medianCurrentBid)}</div>
        </div>
        <div className="rounded-md border border-[var(--line)] bg-[var(--bg)] p-3">
          <div className="text-[11px] text-[var(--fg-faint)]">P75 bid</div>
          <div className="num mt-0.5 text-[15px] font-semibold">{money(s.p75CurrentBid)}</div>
        </div>
      </div>

      {bench.length > 1 && (
        <div className="rounded-md border border-[var(--line)] bg-[var(--bg)] p-3">
          <div className="mb-2 text-[11px] font-medium uppercase tracking-wider text-[var(--fg-faint)]">
            Price Benchmarks
          </div>
          <div className="h-[150px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={bench} margin={{ top: 4, right: 8, left: -10, bottom: 0 }}>
                <CartesianGrid stroke="var(--line)" strokeDasharray="3 3" vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={{ fill: "var(--fg-muted)", fontSize: 11, fontFamily: "var(--font-mono)" }}
                  axisLine={{ stroke: "var(--line)" }}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fill: "var(--fg-faint)", fontSize: 10.5, fontFamily: "var(--font-mono)" }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={(v: number) => `$${Math.round(v / 1000)}k`}
                />
                <Tooltip
                  formatter={(v: unknown) => [money(Number(v)), "Value"]}
                  contentStyle={{
                    background: "var(--surface-1)",
                    border: "1px solid var(--line-strong)",
                    borderRadius: 6,
                    fontSize: 12,
                  }}
                />
                <Bar dataKey="value" fill="var(--fg)" radius={[4, 4, 0, 0]} maxBarSize={32} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      <div className="muted text-[12px]">
        Sample: {s.sampleSize ?? 0} lots ({s.soldCount ?? 0} sold · avg sold {money(s.avgSoldPrice)} · avg retail {money(s.avgRetailValue)})
      </div>

      {data.comps?.length > 0 && (
        <div className="tablecard">
          <table>
            <thead>
              <tr>
                <th>Lot</th>
                <th>Damage</th>
                <th className="right">Bid</th>
                <th className="right">Sold</th>
              </tr>
            </thead>
            <tbody>
              {data.comps.map((c: any) => (
                <tr key={c.lotNumber}>
                  <td className="mono">{c.year} #{c.lotNumber}</td>
                  <td>{c.damage ?? "—"}</td>
                  <td className="right num">{money(c.currentBid)}</td>
                  <td className="right num">{money(c.soldPrice)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function VinDecodePanel({ vin }: { vin?: string | null }) {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!vin || vin.includes("*") || vin.length < 17) return;
    let alive = true;
    setLoading(true);
    setErr(null);
    fetch(`/api/v1/vin/${encodeURIComponent(vin)}/decode`)
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(j.error?.message ?? "VIN decode failed");
        if (alive) setData(j.data);
      })
      .catch((e) => alive && setErr(e.message))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [vin]);

  if (!vin || vin.includes("*") || vin.length < 17) {
    return (
      <p className="muted mt-4 text-[13px]">
        Full 17-character VIN not available yet ({vin ?? "missing"}). Run enrichment or live refresh to reveal the unmasked VIN.
      </p>
    );
  }
  if (loading) return <p className="muted mt-4 text-[13px]">Decoding VIN via NHTSA vPIC…</p>;
  if (err) return <div className="mt-4"><Alert tone="err">{err}</Alert></div>;
  if (!data) return null;

  return (
    <div style={{ marginTop: 16 }} className="stack">
      <div className="rounded-lg border border-[var(--line)] bg-[var(--bg)] p-4">
        <dl className="kv">
          <dt>VIN</dt><dd className="mono">{data.vin}</dd>
          <dt>Vehicle</dt><dd>{[data.year, data.make, data.model, data.trim].filter(Boolean).join(" ") || "—"}</dd>
          <dt>Body class</dt><dd>{data.bodyClass || "—"}</dd>
          <dt>Engine</dt><dd>{data.engine || "—"}</dd>
          <dt>Drive / Fuel</dt><dd>{[data.driveType, data.fuelType].filter(Boolean).join(" · ") || "—"}</dd>
          <dt>Open recalls</dt>
          <dd>
            <span className={`badge ${(data.recallCount ?? 0) > 0 ? "warn" : "good"}`}>
              {data.recallCount ?? 0} recall(s)
            </span>
          </dd>
        </dl>
      </div>
      {Array.isArray(data.recalls) && data.recalls.length > 0 && (
        <div className="stack" style={{ gap: 8 }}>
          {data.recalls.slice(0, 5).map((rec: any, i: number) => (
            <div key={i} className="risk-row">
              <ShieldAlert size={15} className="mt-0.5 shrink-0 text-[var(--warn)]" />
              <div>
                <div className="text-[13px] font-medium text-[var(--fg)]">
                  {rec.Component ?? "Safety Recall"}
                </div>
                <div className="mt-0.5 text-[12px] text-[var(--fg-muted)]">
                  {rec.Summary?.slice(0, 180)}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
