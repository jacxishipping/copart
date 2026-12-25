"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { PageHeader } from "@/components/shell";
import { Alert, Drawer, EmptyState, Toast, useToast } from "@/components/ui";
import { IconExternal, IconStar } from "@/components/icons";
import { fmtInt, money } from "@/lib/format";
import { AiAnalysisPanel, FeeCalculatorPanel } from "@/components/lot-inspector-tabs";

type DealItem = {
  lotNumber: string;
  year: string | null;
  make: string | null;
  model: string | null;
  trim: string | null;
  damage: string | null;
  condition: string | null;
  keysPresent: string | null;
  titleType: string | null;
  yardState: string | null;
  odometerMiles: number | null;
  currentBid: number | null;
  retailValue: number | null;
  thumbnailUrl: string | null;
  archivedThumbnailUrl?: string | null;
  lotUrl: string | null;
  deal: {
    score: number;
    discountPct: number;
    estimatedEquity: number | null;
    totalOutTheDoor: number;
    totalCopartFees: number;
    recommendedMaxBid: number | null;
  };
};

export default function DealsPage() {
  const [deals, setDeals] = useState<DealItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [make, setMake] = useState("");
  const [state, setState] = useState("");
  const [minDiscountPct, setMinDiscountPct] = useState("25");
  const [minRetail, setMinRetail] = useState("8000");
  const [maxBid, setMaxBid] = useState("");
  const [shipping, setShipping] = useState("650");
  const [inspectDeal, setInspectDeal] = useState<DealItem | null>(null);
  const [inspectTab, setInspectTab] = useState<"ai" | "fees">("ai");
  const { toast, show } = useToast();

  const load = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const qs = new URLSearchParams({
        perPage: "36",
        minDiscountPct: minDiscountPct || "25",
        minRetail: minRetail || "5000",
        shipping: shipping || "0",
      });
      if (make.trim()) qs.set("make", make.trim());
      if (state.trim()) qs.set("state", state.trim().toUpperCase());
      if (maxBid.trim()) qs.set("maxBid", maxBid.trim());
      const r = await fetch(`/api/v1/deals?${qs.toString()}`, { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error?.message ?? "Failed to load deals");
      setDeals(j.data ?? []);
      setTotal(j.meta?.total ?? 0);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed");
    } finally {
      setLoading(false);
    }
  }, [make, state, minDiscountPct, minRetail, maxBid, shipping]);

  useEffect(() => {
    void load();
  }, [load]);

  async function watchLot(lotNumber: string) {
    try {
      const r = await fetch("/api/watches", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ lotNumber }),
      });
      if (!r.ok) throw new Error("Could not watch lot");
      show("ok", `Added #${lotNumber} to Watchlist (auto-archiving photos to R2).`);
    } catch (e) {
      show("err", e instanceof Error ? e.message : "Failed");
    }
  }

  return (
    <>
      <PageHeader
        title="Deals Finder"
        sub="Ranked undervalued vehicles after Copart buyer/virtual/gate fees"
      >
        <span className="badge ok num">{fmtInt(total)} matching deals</span>
      </PageHeader>

      <div className="content">
        <Toast toast={toast} />

        <div className="card" style={{ marginBottom: 16 }}>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))",
              gap: 10,
              alignItems: "end",
            }}
          >
            <label className="field">
              <span className="field-label">Make</span>
              <input className="input" placeholder="e.g. TOYOTA" value={make} onChange={(e) => setMake(e.target.value)} />
            </label>
            <label className="field">
              <span className="field-label">State</span>
              <input className="input mono" placeholder="e.g. CA" maxLength={2} value={state} onChange={(e) => setState(e.target.value)} />
            </label>
            <label className="field">
              <span className="field-label">Min discount %</span>
              <input className="input mono" type="number" min={0} max={95} value={minDiscountPct} onChange={(e) => setMinDiscountPct(e.target.value)} />
            </label>
            <label className="field">
              <span className="field-label">Min retail ($)</span>
              <input className="input mono" type="number" min={1000} step={1000} value={minRetail} onChange={(e) => setMinRetail(e.target.value)} />
            </label>
            <label className="field">
              <span className="field-label">Max bid ($)</span>
              <input className="input mono" type="number" placeholder="Any" value={maxBid} onChange={(e) => setMaxBid(e.target.value)} />
            </label>
            <label className="field">
              <span className="field-label">Est. shipping ($)</span>
              <input className="input mono" type="number" min={0} value={shipping} onChange={(e) => setShipping(e.target.value)} />
            </label>
            <button type="button" className="btn primary" onClick={() => void load()} disabled={loading}>
              {loading ? "Scoring…" : "Find deals"}
            </button>
          </div>
        </div>

        {err && <Alert tone="err">{err}</Alert>}

        {!loading && deals.length === 0 ? (
          <EmptyState
            title="No deals match those thresholds"
            hint="Try lowering Min discount % or Min retail value."
          />
        ) : (
          <div className="lot-grid">
            {deals.map((d) => {
              const title = [d.year, d.make, d.model, d.trim].filter(Boolean).join(" ");
              const scoreTone = d.deal.score >= 75 ? "ok" : d.deal.score >= 55 ? "warn" : "neutral";
              return (
                <article key={d.lotNumber} className="lot-card">
                  <div
                    className="lot-card-media"
                    onClick={() => {
                      setInspectDeal(d);
                      setInspectTab("ai");
                    }}
                  >
                    {d.thumbnailUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={d.thumbnailUrl} alt={title} loading="lazy" />
                    ) : (
                      <div style={{ display: "grid", placeItems: "center", height: "100%" }} className="faint">
                        No photo
                      </div>
                    )}
                    <div className="lot-card-badges">
                      <span className={`badge ${scoreTone}`}>Score {d.deal.score}</span>
                      <span className="badge ok">-{d.deal.discountPct}%</span>
                      {d.archivedThumbnailUrl && <span className="badge neutral">R2 CDN</span>}
                    </div>
                  </div>

                  <div className="lot-card-body">
                    <div
                      className="lot-card-title"
                      onClick={() => {
                        setInspectDeal(d);
                        setInspectTab("ai");
                      }}
                    >
                      {title || `Lot #${d.lotNumber}`}
                    </div>
                    <div className="muted" style={{ fontSize: 12 }}>
                      <span className="mono">#{d.lotNumber}</span> · {d.damage ?? "—"} · {d.yardState ?? "—"}
                      {d.odometerMiles ? ` · ${fmtInt(d.odometerMiles)} mi` : ""}
                    </div>
                    <div className="row" style={{ gap: 5, flexWrap: "wrap" }}>
                      {d.condition && /runs and drives/i.test(d.condition) && (
                        <span className="badge ok">Run &amp; Drive</span>
                      )}
                      {d.keysPresent && /^yes$/i.test(d.keysPresent) && (
                        <span className="badge neutral">Keys</span>
                      )}
                      {d.titleType && <span className="badge neutral">{d.titleType}</span>}
                    </div>

                    <div className="lot-card-prices">
                      <div>
                        <div className="faint" style={{ fontSize: 10.5 }}>Current bid / OTD</div>
                        <div className="num" style={{ fontWeight: 650 }}>
                          {money(d.currentBid)} <span className="faint">/ {money(d.deal.totalOutTheDoor)}</span>
                        </div>
                      </div>
                      <div>
                        <div className="faint" style={{ fontSize: 10.5 }}>Est. equity</div>
                        <div className="num" style={{ fontWeight: 650, color: "var(--good)" }}>
                          +{money(d.deal.estimatedEquity)}
                        </div>
                      </div>
                    </div>

                    <div className="lot-card-foot">
                      <button
                        type="button"
                        className="btn primary sm"
                        style={{ flex: 1 }}
                        onClick={() => {
                          setInspectDeal(d);
                          setInspectTab("ai");
                        }}
                      >
                        AI Analyze
                      </button>
                      <button
                        type="button"
                        className="btn ghost sm"
                        onClick={() => void watchLot(d.lotNumber)}
                        title="Watch lot"
                      >
                        <IconStar size={14} />
                      </button>
                      <Link
                        href={`/lots?lot=${encodeURIComponent(d.lotNumber)}`}
                        className="btn ghost sm"
                        title="Open full catalog drawer"
                      >
                        <IconExternal size={14} />
                      </Link>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {inspectDeal && (
          <Drawer
            title={[inspectDeal.year, inspectDeal.make, inspectDeal.model].filter(Boolean).join(" ")}
            sub={`Lot #${inspectDeal.lotNumber} · Deal Score ${inspectDeal.deal.score}/100 · -${inspectDeal.deal.discountPct}%`}
            onClose={() => setInspectDeal(null)}
          >
            <div className="drawer-tabs">
              <button
                type="button"
                className={`drawer-tab${inspectTab === "ai" ? " active" : ""}`}
                onClick={() => setInspectTab("ai")}
              >
                AI Vision Appraisal
              </button>
              <button
                type="button"
                className={`drawer-tab${inspectTab === "fees" ? " active" : ""}`}
                onClick={() => setInspectTab("fees")}
              >
                Fee Calculator
              </button>
            </div>
            {inspectTab === "ai" ? (
              <AiAnalysisPanel
                lotNumber={inspectDeal.lotNumber}
                defaultBid={inspectDeal.currentBid ?? 0}
              />
            ) : (
              <FeeCalculatorPanel
                lotNumber={inspectDeal.lotNumber}
                initialBid={inspectDeal.currentBid ?? 0}
              />
            )}
          </Drawer>
        )}
      </div>
    </>
  );
}
