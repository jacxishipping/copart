"use client";

import { useEffect, useState } from "react";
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
  const [msg, setMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  async function archiveToR2() {
    setArchiving(true);
    setMsg(null);
    try {
      const r = await fetch(`/api/v1/lots/${encodeURIComponent(lotNumber)}/archive-images`, {
        method: "POST",
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error?.message ?? "Archive failed");
      const urls = j.data?.archivedUrls ?? [];
      setMsg({ tone: "ok", text: `Archived ${j.data?.uploadedCount ?? urls.length} photo(s) to Cloudflare R2.` });
      onArchived?.(urls);
    } catch (e) {
      setMsg({ tone: "err", text: e instanceof Error ? e.message : "Archive failed" });
    } finally {
      setArchiving(false);
    }
  }

  async function refreshLive() {
    setRefreshing(true);
    setMsg(null);
    try {
      const r = await fetch(`/api/v1/lots/${encodeURIComponent(lotNumber)}/refresh`, {
        method: "POST",
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error?.message ?? "Refresh failed");
      setMsg({ tone: "ok", text: `Live refresh queued (run ${j.data?.runId?.slice(0, 10) ?? "queued"}).` });
    } catch (e) {
      setMsg({ tone: "err", text: e instanceof Error ? e.message : "Refresh failed" });
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className="btn ghost sm"
        onClick={() => void archiveToR2()}
        disabled={archiving}
        title="Permanently copy lot photos to Cloudflare R2 CDN"
      >
        {archiving ? "Archiving…" : archivedCount > 0 ? `R2 Archived (${archivedCount})` : "Archive to R2"}
      </button>
      <button
        type="button"
        className="btn ghost sm"
        onClick={() => void refreshLive()}
        disabled={refreshing}
        title="Queue an on-demand live Copart refresh on the worker"
      >
        {refreshing ? "Queueing…" : "Live refresh"}
      </button>
      {msg && (
        <div style={{ width: "100%", marginTop: 6 }}>
          <Alert tone={msg.tone}>{msg.text}</Alert>
        </div>
      )}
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
    res?.verdict === "BUY" ? "ok" : res?.verdict === "PASS" ? "err" : "warn";

  return (
    <div style={{ marginTop: 14 }} className="stack">
      <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
        <label className="field" style={{ flex: 1, minWidth: 110 }}>
          <span className="field-label">Shipping ($)</span>
          <input
            className="input mono"
            type="number"
            value={shipping}
            onChange={(e) => setShipping(e.target.value)}
          />
        </label>
        <label className="field" style={{ flex: 1, minWidth: 110 }}>
          <span className="field-label">Target margin (%)</span>
          <input
            className="input mono"
            type="number"
            value={targetMargin}
            onChange={(e) => setTargetMargin(e.target.value)}
          />
        </label>
        <button
          type="button"
          className="btn primary sm"
          disabled={loading}
          onClick={() => void run(true)}
        >
          {loading ? "Analyzing photos…" : "Re-run Gemini Vision"}
        </button>
      </div>

      {err && <Alert tone="err">{err}</Alert>}

      {loading && !res && (
        <div className="verdict-card">
          <span className="muted" style={{ fontSize: 12.5 }}>
            Inspecting vehicle metadata &amp; photos with Gemini Vision…
          </span>
        </div>
      )}

      {res && (
        <div className="verdict-card">
          <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
            <div className="row" style={{ gap: 8 }}>
              <span className={`badge ${verdictTone}`} style={{ fontSize: 12.5, padding: "4px 10px" }}>
                {res.verdict}
              </span>
              <strong style={{ fontSize: 15 }} className="num">
                Score {res.score}/100
              </strong>
            </div>
            <span className="badge neutral mono">{res.mode}</span>
          </div>

          {res.visionFindings?.summary && (
            <p style={{ margin: 0, fontSize: 13, lineHeight: 1.45 }}>
              {res.visionFindings.summary}
            </p>
          )}

          {res.visionFindings && (
            <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
              <span className="badge neutral">Airbags: {res.visionFindings.airbagsDeployed}</span>
              <span className="badge neutral">Structure: {res.visionFindings.structuralRisk}</span>
              <span className="badge neutral">Flood: {res.visionFindings.floodIndicators}</span>
              <span className="badge neutral">{res.visionFindings.imagesAnalyzed} photo(s) inspected</span>
            </div>
          )}

          <div className="kpis" style={{ gridTemplateColumns: "repeat(3, 1fr)", margin: 0 }}>
            <div className="kpi" style={{ padding: "8px 10px" }}>
              <div className="l">Est. repair</div>
              <div className="v" style={{ fontSize: 15 }}>
                {money(res.repairEstimate?.mid)}
              </div>
              <div className="s">
                {money(res.repairEstimate?.low)} – {money(res.repairEstimate?.high)}
              </div>
            </div>
            <div className="kpi" style={{ padding: "8px 10px" }}>
              <div className="l">Max safe bid</div>
              <div className="v" style={{ fontSize: 15 }}>
                {money(res.costSummary?.maxSafeBid)}
              </div>
              <div className="s">all-in {money(res.costSummary?.allInWithMidRepair)}</div>
            </div>
            <div className="kpi" style={{ padding: "8px 10px" }}>
              <div className="l">Proj. profit</div>
              <div className="v" style={{ fontSize: 15 }}>
                {money(res.costSummary?.projectedProfitMid)}
              </div>
              <div className="s">
                {res.costSummary?.projectedMarginPct !== null
                  ? `${res.costSummary.projectedMarginPct}% margin`
                  : "—"}
              </div>
            </div>
          </div>

          {res.riskFlags?.length > 0 && (
            <div className="stack" style={{ gap: 6 }}>
              <div className="section-title" style={{ marginTop: 4 }}>Risk flags</div>
              {res.riskFlags.map((rf: any, i: number) => (
                <div key={i} className="risk-row">
                  <span className={`badge ${rf.severity === "high" ? "err" : rf.severity === "medium" ? "warn" : "neutral"}`}>
                    {rf.severity}
                  </span>
                  <span>{rf.message}</span>
                </div>
              ))}
            </div>
          )}

          {res.positives?.length > 0 && (
            <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
              {res.positives.map((p: string, i: number) => (
                <span key={i} className="badge ok">✓ {p}</span>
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
    <div style={{ marginTop: 14 }} className="stack">
      <div className="row" style={{ gap: 10 }}>
        <label className="field" style={{ flex: 1 }}>
          <span className="field-label">Your bid ($)</span>
          <input className="input mono" type="number" min={0} step={100} value={bid} onChange={(e) => setBid(e.target.value)} />
        </label>
        <label className="field" style={{ flex: 1 }}>
          <span className="field-label">Shipping ($)</span>
          <input className="input mono" type="number" min={0} step={50} value={shipping} onChange={(e) => setShipping(e.target.value)} />
        </label>
      </div>
      {err && <Alert tone="err">{err}</Alert>}
      {est && (
        <dl className="kv">
          <dt>Hammer bid</dt>
          <dd className="num">{money(est.bid)}</dd>
          <dt>Copart buyer fee</dt>
          <dd className="num">{money(est.buyerFee)}</dd>
          <dt>Virtual bid fee</dt>
          <dd className="num">{money(est.virtualBidFee)}</dd>
          <dt>Gate + Env + Title</dt>
          <dd className="num">{money((est.gateFee ?? 0) + (est.environmentalFee ?? 0) + (est.titleFee ?? 0))}</dd>
          <dt>Total Copart fees</dt>
          <dd className="num"><strong>{money(est.totalCopartFees)}</strong></dd>
          <dt>Shipping</dt>
          <dd className="num">{money(est.shipping)}</dd>
          <dt>Total out-the-door</dt>
          <dd className="num" style={{ color: "var(--accent)", fontWeight: 700 }}>{money(est.totalOutTheDoor)}</dd>
          <dt>Est. equity vs retail</dt>
          <dd className="num" style={{ color: (est.estimatedEquity ?? 0) > 0 ? "var(--good)" : "var(--bad)" }}>
            {money(est.estimatedEquity)} {est.discountPct !== null ? `(${est.discountPct}% off)` : ""}
          </dd>
          <dt>Recommended max bid</dt>
          <dd className="num">{money(est.recommendedMaxBid)}</dd>
        </dl>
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
    return <p className="muted" style={{ marginTop: 14 }}>Make and model required for comps.</p>;
  }
  if (loading) return <p className="muted" style={{ marginTop: 14 }}>Loading market comparables…</p>;
  if (!data) return null;

  const s = data.stats ?? {};
  return (
    <div style={{ marginTop: 14 }} className="stack">
      <div className="kpis" style={{ gridTemplateColumns: "repeat(3, 1fr)", margin: 0 }}>
        <div className="kpi" style={{ padding: "8px 10px" }}>
          <div className="l">P25 bid</div>
          <div className="v" style={{ fontSize: 15 }}>{money(s.p25CurrentBid)}</div>
        </div>
        <div className="kpi" style={{ padding: "8px 10px" }}>
          <div className="l">Median bid</div>
          <div className="v" style={{ fontSize: 15 }}>{money(s.medianCurrentBid)}</div>
        </div>
        <div className="kpi" style={{ padding: "8px 10px" }}>
          <div className="l">P75 bid</div>
          <div className="v" style={{ fontSize: 15 }}>{money(s.p75CurrentBid)}</div>
        </div>
      </div>
      <div className="muted" style={{ fontSize: 12 }}>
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
      <p className="muted" style={{ marginTop: 14 }}>
        Full 17-character VIN not available yet ({vin ?? "missing"}). Run enrichment or live refresh to reveal the unmasked VIN.
      </p>
    );
  }
  if (loading) return <p className="muted" style={{ marginTop: 14 }}>Decoding VIN via NHTSA vPIC…</p>;
  if (err) return <div style={{ marginTop: 14 }}><Alert tone="err">{err}</Alert></div>;
  if (!data) return null;

  return (
    <div style={{ marginTop: 14 }} className="stack">
      <dl className="kv">
        <dt>VIN</dt><dd className="mono">{data.vin}</dd>
        <dt>Vehicle</dt><dd>{[data.year, data.make, data.model, data.trim].filter(Boolean).join(" ") || "—"}</dd>
        <dt>Body class</dt><dd>{data.bodyClass || "—"}</dd>
        <dt>Engine</dt><dd>{data.engine || "—"}</dd>
        <dt>Drive / Fuel</dt><dd>{[data.driveType, data.fuelType].filter(Boolean).join(" · ") || "—"}</dd>
        <dt>Open recalls</dt>
        <dd>
          <span className={`badge ${(data.recallCount ?? 0) > 0 ? "warn" : "ok"}`}>
            {data.recallCount ?? 0} recall(s)
          </span>
        </dd>
      </dl>
      {Array.isArray(data.recalls) && data.recalls.length > 0 && (
        <div className="stack" style={{ gap: 6 }}>
          {data.recalls.slice(0, 5).map((rec: any, i: number) => (
            <div key={i} className="risk-row">
              <span className="badge warn">Recall</span>
              <div>
                <strong>{rec.Component ?? "Safety Recall"}</strong>
                <div className="muted" style={{ fontSize: 11.5 }}>{rec.Summary?.slice(0, 160)}</div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
