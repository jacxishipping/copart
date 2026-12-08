"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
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
      show("ok", `Removed lot ${lotNumber}`);
    } catch (e) {
      show("err", e instanceof Error ? e.message : "error");
    } finally {
      setBusy(null);
    }
  }

  const under = (rows ?? []).filter((w) => w.belowTarget).length;

  return (
    <>
      <PageHeader
        title="Watchlist"
        sub={
          rows === null
            ? "Loading…"
            : `${rows.length} watched${under ? ` · ${under} at or below target` : ""}`
        }
      />

      <div className="content">
        {err && <Alert tone="err">{err}</Alert>}

        {rows === null ? (
          // Not SkeletonRows: that emits <tr> and must live inside a table.
          <div className="tablecard" aria-busy="true">
            <div className="stack" style={{ padding: 16 }}>
              {Array.from({ length: 6 }).map((_, i) => (
                <span key={i} className="sk w-70" style={{ height: 14 }} />
              ))}
            </div>
          </div>
        ) : rows.length === 0 ? (
          <EmptyState
            title="Nothing watched yet"
            hint="Open any lot in the catalog and choose Watch to track its bid against your target price."
            action={
              <Link className="btn" href="/lots">
                Browse catalog
              </Link>
            }
          />
        ) : (
          <div className="tablecard">
            <div className="tablescroll">
              <table>
                <thead>
                  <tr>
                    <th style={{ width: "104px" }}>Lot</th>
                    <th>Vehicle</th>
                    <th style={{ width: "120px" }}>Damage</th>
                    <th style={{ width: "96px", textAlign: "right" }}>Bid</th>
                    <th style={{ width: "112px", textAlign: "right" }}>Target</th>
                    <th style={{ width: "88px", textAlign: "right" }}>Miles</th>
                    <th style={{ width: "104px" }}>Auction</th>
                    <th style={{ width: "52px" }}>
                      <span className="sr-only">Remove</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((w) => (
                    <tr key={w.id}>
                      <td className="mono">
                        <Link href={`/lots?lot=${encodeURIComponent(w.lotNumber)}`}>
                          {w.lotNumber}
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
                      <td>{w.lot.damage ?? "—"}</td>
                      <td className="num mono">{money(w.lot.currentBid)}</td>
                      <td className="num mono">
                        {w.targetPrice === null ? (
                          <span className="faint">—</span>
                        ) : (
                          <span className={w.belowTarget ? "pill ok" : ""}>
                            {money(w.targetPrice)}
                          </span>
                        )}
                      </td>
                      <td className="num mono">{fmtInt(w.lot.odometerMiles)}</td>
                      <td className="mono">{day(w.lot.auctionDate)}</td>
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
