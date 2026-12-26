"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Bookmark, ExternalLink, Search, Sparkles } from "lucide-react";
import { PageHeader } from "@/components/shell";
import { Alert, Drawer, EmptyState, Toast, useToast } from "@/components/ui";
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
        sub="Ranked undervalued vehicles after Copart buyer, virtual, and gate fees"
      >
        <span className="badge good num">{fmtInt(total)} matching deals</span>
      </PageHeader>

      <div className="content">
        <Toast toast={toast} />

        <div className="card mb-5">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-7 lg:items-end">
            <label className="field" style={{ marginBottom: 0 }}>
              <span className="field-label">Make</span>
              <input placeholder="e.g. TOYOTA" value={make} onChange={(e) => setMake(e.target.value)} />
            </label>
            <label className="field" style={{ marginBottom: 0 }}>
              <span className="field-label">State</span>
              <input className="mono" placeholder="CA" maxLength={2} value={state} onChange={(e) => setState(e.target.value)} />
            </label>
            <label className="field" style={{ marginBottom: 0 }}>
              <span className="field-label">Min discount %</span>
              <input className="mono" type="number" min={0} max={95} value={minDiscountPct} onChange={(e) => setMinDiscountPct(e.target.value)} />
            </label>
            <label className="field" style={{ marginBottom: 0 }}>
              <span className="field-label">Min retail ($)</span>
              <input className="mono" type="number" min={1000} step={1000} value={minRetail} onChange={(e) => setMinRetail(e.target.value)} />
            </label>
            <label className="field" style={{ marginBottom: 0 }}>
              <span className="field-label">Max bid ($)</span>
              <input className="mono" type="number" placeholder="Any" value={maxBid} onChange={(e) => setMaxBid(e.target.value)} />
            </label>
            <label className="field" style={{ marginBottom: 0 }}>
              <span className="field-label">Shipping ($)</span>
              <input className="mono" type="number" min={0} value={shipping} onChange={(e) => setShipping(e.target.value)} />
            </label>
            <button type="button" className="btn primary" onClick={() => void load()} disabled={loading}>
              <Search size={13.5} />
              {loading ? "Scoring…" : "Find deals"}
            </button>
          </div>
        </div>

        {err && <div className="mb-4"><Alert tone="err">{err}</Alert></div>}

        {loading && deals.length === 0 ? (
          <div className="lot-grid">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="lot-card">
                <div className="aspect-[16/10] animate-pulse bg-[var(--surface-2)]" />
                <div className="space-y-2.5 p-4">
                  <div className="sk w-70" />
                  <div className="sk w-40" />
                </div>
              </div>
            ))}
          </div>
        ) : deals.length === 0 ? (
          <EmptyState
            title="No deals match those thresholds"
            hint="Try lowering Min discount % or Min retail value."
          />
        ) : (
          <div className="lot-grid">
            {deals.map((d) => {
              const title = [d.year, d.make, d.model, d.trim].filter(Boolean).join(" ");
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
                      <div className="grid h-full place-items-center text-[12px] text-[var(--fg-faint)]">
                        No photo
                      </div>
                    )}
                    <div className="lot-card-badges">
                      <span className="rounded-full bg-black/80 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-white backdrop-blur-sm">
                        Score {d.deal.score}
                      </span>
                      <span className="rounded-full bg-emerald-500/90 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-black">
                        -{d.deal.discountPct}%
                      </span>
                      {d.archivedThumbnailUrl && (
                        <span className="rounded-full bg-black/75 px-2 py-0.5 font-mono text-[10.5px] text-zinc-200 backdrop-blur-sm">
                          R2
                        </span>
                      )}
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
                    <div className="muted text-[12px]">
                      <span className="mono">#{d.lotNumber}</span> · {d.damage ?? "—"} · {d.yardState ?? "—"}
                      {d.odometerMiles ? ` · ${fmtInt(d.odometerMiles)} mi` : ""}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {d.condition && /runs and drives/i.test(d.condition) && (
                        <span className="badge good">Run &amp; Drive</span>
                      )}
                      {d.keysPresent && /^yes$/i.test(d.keysPresent) && (
                        <span className="badge neutral">Keys</span>
                      )}
                      {d.titleType && <span className="badge neutral">{d.titleType}</span>}
                    </div>

                    <div className="lot-card-prices">
                      <div>
                        <div className="text-[10.5px] text-[var(--fg-faint)]">Bid / Out-the-door</div>
                        <div className="num text-[13.5px] font-semibold">
                          {money(d.currentBid)}{" "}
                          <span className="text-[12px] font-normal text-[var(--fg-faint)]">
                            / {money(d.deal.totalOutTheDoor)}
                          </span>
                        </div>
                      </div>
                      <div>
                        <div className="text-[10.5px] text-[var(--fg-faint)]">Est. equity</div>
                        <div className="num text-[13.5px] font-semibold text-[var(--good)]">
                          +{money(d.deal.estimatedEquity)}
                        </div>
                      </div>
                    </div>

                    <div className="lot-card-foot">
                      <button
                        type="button"
                        className="btn primary sm flex-1"
                        onClick={() => {
                          setInspectDeal(d);
                          setInspectTab("ai");
                        }}
                      >
                        <Sparkles size={13} />
                        AI Analyze
                      </button>
                      <button
                        type="button"
                        className="btn sm"
                        onClick={() => void watchLot(d.lotNumber)}
                        title="Add to Watchlist"
                      >
                        <Bookmark size={13.5} />
                      </button>
                      <Link
                        href={`/lots?q=${encodeURIComponent(d.lotNumber)}`}
                        className="btn sm"
                        title="Open in Catalog"
                      >
                        <ExternalLink size={13.5} />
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
