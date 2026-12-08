"use client";
import { useCallback, useEffect, useMemo, useState } from "react";

type Row = {
  lotNumber: string;
  year: string | null;
  make: string | null;
  model: string | null;
  trim: string | null;
  damage: string | null;
  odometer: string | null;
  currentBid: number | null;
  retailValue: number | null;
  minBid: number | null;
  auctionDate: string | null;
  yardName: string | null;
  yardState: string | null;
  titleState: string | null;
  imageCount: number | null;
  detailEnriched: number;
  vin: string | null;
  lotUrl: string | null;
};

const COLS: { key: string; label: string; num?: boolean }[] = [
  { key: "lotNumber", label: "Lot" },
  { key: "auctionDate", label: "Auction" },
  { key: "year", label: "Year" },
  { key: "make", label: "Make" },
  { key: "model", label: "Model" },
  { key: "damage", label: "Damage" },
  { key: "odometer", label: "Odometer" },
  { key: "currentBid", label: "Bid", num: true },
  { key: "retailValue", label: "Retail", num: true },
  { key: "yardState", label: "State" },
];

const fmtInt = (n: number | null) =>
  n === null || n === undefined ? "—" : new Intl.NumberFormat("en-US").format(n);
const money = (n: number | null) =>
  n === null || n === undefined
    ? "—"
    : "$" + new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(n);

export default function CatalogPage() {
  const [rows, setRows] = useState<Row[]>([]);
  const [total, setTotal] = useState(0);
  const [pages, setPages] = useState(1);
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState("scrapedAt");
  const [dir, setDir] = useState<"asc" | "desc">("desc");
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [enrichedOnly, setEnrichedOnly] = useState(false);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [sel, setSel] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQ(q);
      setPage(1);
    }, 320);
    return () => clearTimeout(t);
  }, [q]);

  const load = useCallback(async () => {
    setLoading(true);
    setErr(null);
    const u = new URLSearchParams({
      page: String(page),
      perPage: "50",
      sort,
      dir,
    });
    if (debouncedQ) u.set("q", debouncedQ);
    if (enrichedOnly) u.set("enriched", "1");
    try {
      const r = await fetch(`/api/lots?${u}`);
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "Failed to load");
      setRows(d.rows);
      setTotal(d.total);
      setPages(d.pages);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to load");
    } finally {
      setLoading(false);
    }
  }, [page, sort, dir, debouncedQ, enrichedOnly]);

  useEffect(() => {
    void load();
  }, [load]);

  function clickSort(key: string) {
    if (key === sort) setDir(dir === "asc" ? "desc" : "asc");
    else {
      setSort(key);
      setDir("desc");
    }
    setPage(1);
  }

  const start = total === 0 ? 0 : (page - 1) * 50 + 1;
  const end = Math.min(page * 50, total);

  return (
    <>
      <div className="topbar">
        <h1>Catalog</h1>
        <div className="spacer" />
        <input
          placeholder="Lot, VIN, make, model…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          style={{ width: 260 }}
        />
        <label
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            margin: 0,
            fontSize: 12.5,
          }}
        >
          <input
            type="checkbox"
            checked={enrichedOnly}
            onChange={(e) => {
              setEnrichedOnly(e.target.checked);
              setPage(1);
            }}
            style={{ width: "auto", padding: 0 }}
          />
          Enriched only
        </label>
      </div>

      <div className="content">
        {err && (
          <p style={{ color: "var(--bad)", fontSize: 13 }} role="alert">
            {err}
          </p>
        )}

        <div className="card" style={{ padding: 0, overflow: "hidden" }}>
          <div style={{ overflow: "auto", maxHeight: "calc(100vh - 232px)" }}>
            <table>
              <thead>
                <tr>
                  {COLS.map((c) => (
                    <th key={c.key} onClick={() => clickSort(c.key)}>
                      {c.label}
                      {sort === c.key ? (dir === "asc" ? " ↑" : " ↓") : ""}
                    </th>
                  ))}
                  <th style={{ cursor: "default" }}>Img</th>
                </tr>
              </thead>
              <tbody>
                {loading && rows.length === 0 && (
                  <tr>
                    <td colSpan={COLS.length + 1} className="muted">
                      Loading…
                    </td>
                  </tr>
                )}
                {!loading && rows.length === 0 && (
                  <tr>
                    <td colSpan={COLS.length + 1} className="muted">
                      No lots match.
                    </td>
                  </tr>
                )}
                {rows.map((r) => (
                  <tr key={r.lotNumber} onClick={() => setSel(r.lotNumber)}>
                    <td className="mono">{r.lotNumber}</td>
                    <td className="muted">{r.auctionDate ?? "—"}</td>
                    <td>{r.year ?? "—"}</td>
                    <td>{r.make ?? "—"}</td>
                    <td>{r.model ?? "—"}</td>
                    <td>{r.damage ?? "—"}</td>
                    <td className="muted">{r.odometer ?? "—"}</td>
                    <td style={{ textAlign: "right" }}>{money(r.currentBid)}</td>
                    <td style={{ textAlign: "right" }} className="muted">
                      {money(r.retailValue)}
                    </td>
                    <td>{r.yardState ?? "—"}</td>
                    <td className="muted">{fmtInt(r.imageCount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="pager">
          <button
            className="btn sm"
            disabled={page <= 1 || loading}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            Prev
          </button>
          <button
            className="btn sm"
            disabled={page >= pages || loading}
            onClick={() => setPage((p) => p + 1)}
          >
            Next
          </button>
          <span className="muted" style={{ fontSize: 12.5 }}>
            {fmtInt(start)}–{fmtInt(end)} of {fmtInt(total)}
          </span>
          {loading && <span className="muted" style={{ fontSize: 12 }}>updating…</span>}
        </div>
      </div>

      {sel && <LotDrawer lotNumber={sel} onClose={() => setSel(null)} />}
    </>
  );
}

function LotDrawer({
  lotNumber,
  onClose,
}: {
  lotNumber: string;
  onClose: () => void;
}) {
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setData(null);
    fetch(`/api/lot?lot=${encodeURIComponent(lotNumber)}`)
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error ?? "Failed");
        if (alive) setData(d);
      })
      .catch((e) => alive && setErr(e.message));
    return () => {
      alive = false;
    };
  }, [lotNumber]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const imgs = useMemo<string[]>(() => {
    const raw = data?.lot?.images;
    if (!Array.isArray(raw)) return [];
    return raw
      .map((x: any) => (typeof x === "string" ? x : x?.url ?? x?.src))
      .filter(Boolean)
      .slice(0, 24);
  }, [data]);

  const L = data?.lot;

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <div className="drawer" onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: "space-between" }}>
          <div>
            <h2>{L ? `${L.year ?? ""} ${L.make ?? ""} ${L.model ?? ""}`.trim() || lotNumber : lotNumber}</h2>
            <div className="muted mono" style={{ fontSize: 12 }}>
              Lot {lotNumber}
            </div>
          </div>
          <button className="btn sm" onClick={onClose}>
            Close
          </button>
        </div>

        {err && <p style={{ color: "var(--bad)" }}>{err}</p>}
        {!L && !err && <p className="muted">Loading…</p>}

        {L && (
          <>
            <div className="section-title">Vehicle</div>
            <dl className="kv">
              <dt>VIN</dt><dd className="mono">{L.vin ?? "—"}</dd>
              <dt>Trim</dt><dd>{L.trim ?? "—"}</dd>
              <dt>Body</dt><dd>{L.bodyStyle ?? "—"}</dd>
              <dt>Engine</dt><dd>{L.engine ?? "—"}</dd>
              <dt>Drive</dt><dd>{L.drive ?? "—"}</dd>
              <dt>Transmission</dt><dd>{L.transmission ?? "—"}</dd>
              <dt>Fuel</dt><dd>{L.fuel ?? "—"}</dd>
              <dt>Color</dt><dd>{L.color ?? "—"}</dd>
              <dt>Odometer</dt><dd>{L.odometer ?? "—"}</dd>
            </dl>

            <div className="section-title">Auction</div>
            <dl className="kv">
              <dt>Auction date</dt><dd>{L.auctionDate ?? "—"}</dd>
              <dt>Yard</dt><dd>{L.yardName ?? "—"}</dd>
              <dt>State</dt><dd>{L.yardState ?? "—"}</dd>
              <dt>Title</dt><dd>{L.titleType ?? "—"} / {L.titleState ?? "—"}</dd>
              <dt>Damage</dt><dd>{L.damage ?? "—"}{L.secondaryDamage ? ` / ${L.secondaryDamage}` : ""}</dd>
              <dt>Condition</dt><dd>{L.condition ?? "—"}</dd>
              <dt>Current bid</dt><dd>{money(L.currentBid)}</dd>
              <dt>Buy now</dt><dd>{money(L.buyNow)}</dd>
              <dt>Retail value</dt><dd>{money(L.retailValue)}</dd>
              <dt>Min bid</dt><dd>{money(L.minBid)}</dd>
              <dt>Bid status</dt><dd>{L.bidStatus ?? "—"}</dd>
              <dt>Sale status</dt><dd>{L.saleStatus ?? "—"}</dd>
              <dt>Seller</dt><dd>{L.seller ?? "—"}</dd>
            </dl>

            <div className="section-title">
              Images ({L.imageCount ?? 0})
            </div>
            {imgs.length === 0 ? (
              <p className="muted" style={{ fontSize: 13 }}>No images stored.</p>
            ) : (
              <div className="gallery">
                {imgs.map((u, i) => (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img key={i} src={u} alt="" loading="lazy" />
                ))}
              </div>
            )}

            {data?.bids?.length > 0 && (
              <>
                <div className="section-title">Bid history</div>
                <table>
                  <thead>
                    <tr>
                      <th style={{ cursor: "default" }}>When</th>
                      <th style={{ cursor: "default" }}>Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.bids.map((b: any, i: number) => (
                      <tr key={i} style={{ cursor: "default" }}>
                        <td className="muted">
                          {new Date(b.ts).toISOString().replace("T", " ").slice(0, 16)}
                        </td>
                        <td>{money(b.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}

            {L.lotUrl && (
              <p style={{ marginTop: 18 }}>
                <a href={L.lotUrl} target="_blank" rel="noreferrer noopener">
                  Open on Copart ↗
                </a>
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
