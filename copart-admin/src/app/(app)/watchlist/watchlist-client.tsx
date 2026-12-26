"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, Sparkles } from "lucide-react";
import { PageHeader } from "@/components/shell";
import { Alert, EmptyState, Toast, useToast } from "@/components/ui";
import { IconX } from "@/components/icons";
import { day, fmtInt, money } from "@/lib/format";

type WatchRow = {
  id: string;
  lotNumber: string;
  note: string | null;
  targetPrice: number | null;
  belowTarget: boolean;
  lot: {
    lotNumber: string;
    year: number | null;
    make: string | null;
    model: string | null;
    damage: string | null;
    currentBid: number | null;
    retailValue: number | null;
    auctionDate: string | null;
    yardState: string | null;
    saleStatus: string | null;
    odometerMiles: number | null;
  };
};

export default function WatchlistClient() {
  const [rows, setRows] = useState<WatchRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const { toast, show } = useToast();

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/watches", { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "Could not load watchlist");
      setRows(j.watches ?? []);
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "error");
      setRows([]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function remove(lotNumber: string) {
    setBusy(lotNumber);
    try {
      const r = await fetch(`/api/watches?lot=${encodeURIComponent(lotNumber)}`, {
        method: "DELETE",
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.error ?? "Could not remove");
      }
      setRows((cur) => (cur ?? []).filter((w) => w.lotNumber !== lotNumber));
      show("ok", `Removed lot #${lotNumber} from Watchlist`);
    } catch (e) {
      show("err", e instanceof Error ? e.message : "error");
    } finally {
      setBusy(null);
    }
  }

  const list = rows ?? [];
  const under = list.filter((w) => w.belowTarget).length;
  const totalBid = list.reduce((sum, w) => sum + (w.lot.currentBid ?? 0), 0);
  const totalRetail = list.reduce((sum, w) => sum + (w.lot.retailValue ?? 0), 0);

  return (
    <>
      <PageHeader
        title="Watchlist"
        sub={
          rows === null
            ? "Loading watched vehicles…"
            : `${rows.length} watched · photos auto-archive to Cloudflare R2`
        }
      >
        <div className="flex items-center gap-2">
          <Link href="/deals" className="btn sm">
            <Sparkles size={13.5} />
            Deals Finder
          </Link>
          <Link href="/lots" className="btn primary sm">
            Browse Catalog
            <ArrowUpRight size={13.5} />
          </Link>
        </div>
      </PageHeader>

      <div className="content">
        {err && <div className="mb-4"><Alert tone="err">{err}</Alert></div>}

        {rows !== null && rows.length > 0 && (
          <div className="kpis">
            <div className="kpi">
              <div className="l">Tracked Vehicles</div>
              <div className="v">{fmtInt(list.length)}</div>
              <div className="s">monitored by auction sniper</div>
            </div>
            <div className="kpi">
              <div className="l">At or Below Target</div>
              <div className="v" style={{ color: under > 0 ? "var(--good)" : undefined }}>
                {fmtInt(under)}
              </div>
              <div className="s">eligible for buy alerts</div>
            </div>
            <div className="kpi">
              <div className="l">Combined Active Bids</div>
              <div className="v">{money(totalBid)}</div>
              <div className="s">sum of current bids</div>
            </div>
            <div className="kpi">
              <div className="l">Combined Est. Retail</div>
              <div className="v">{money(totalRetail)}</div>
              <div className="s">estimated market value</div>
            </div>
          </div>
        )}

        {rows === null ? (
          <div className="tablecard" aria-busy="true">
            <div className="stack" style={{ padding: 18 }}>
              {Array.from({ length: 6 }).map((_, i) => (
                <span key={i} className="sk w-70" style={{ height: 14 }} />
              ))}
            </div>
          </div>
        ) : rows.length === 0 ? (
          <div className="card">
            <EmptyState
              title="Nothing watched yet"
              hint="Open any lot in the Catalog or Deals Finder and click Watch to track its bid against your target price."
              action={
                <Link className="btn primary sm" href="/deals">
                  Explore Deals Finder
                </Link>
              }
            />
          </div>
        ) : (
          <div className="tablecard">
            <div className="tablescroll">
              <table>
                <thead>
                  <tr>
                    <th style={{ width: "110px" }}>Lot</th>
                    <th>Vehicle</th>
                    <th style={{ width: "130px" }}>Damage</th>
                    <th className="right" style={{ width: "104px" }}>Bid</th>
                    <th className="right" style={{ width: "120px" }}>Target</th>
                    <th className="right" style={{ width: "96px" }}>Miles</th>
                    <th style={{ width: "112px" }}>Auction</th>
                    <th style={{ width: "52px" }}>
                      <span className="sr-only">Remove</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((w) => (
                    <tr key={w.id}>
                      <td className="mono">
                        <Link href={`/lots?q=${encodeURIComponent(w.lotNumber)}`}>
                          #{w.lotNumber}
                        </Link>
                      </td>
                      <td>
                        <div className="cellmain">
                          {[w.lot.year, w.lot.make, w.lot.model]
                            .filter(Boolean)
                            .join(" ") || "—"}
                        </div>
                        {w.note && <div className="cellsub">{w.note}</div>}
                      </td>
                      <td className="muted">{w.lot.damage ?? "—"}</td>
                      <td className="right num mono">{money(w.lot.currentBid)}</td>
                      <td className="right num mono">
                        {w.targetPrice === null ? (
                          <span className="faint">—</span>
                        ) : (
                          <span className={w.belowTarget ? "badge good" : "badge neutral"}>
                            {money(w.targetPrice)}
                          </span>
                        )}
                      </td>
                      <td className="right num mono muted">{fmtInt(w.lot.odometerMiles)}</td>
                      <td className="mono muted">{day(w.lot.auctionDate)}</td>
                      <td>
                        <button
                          type="button"
                          className="iconbtn"
                          aria-label={`Remove lot ${w.lotNumber} from watchlist`}
                          disabled={busy === w.lotNumber}
                          onClick={() => void remove(w.lotNumber)}
                        >
                          <IconX size={15} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
      <Toast toast={toast} />
    </>
  );
}
