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
  odometerMiles: number | null;
  currentBid: number | null;
  retailValue: number | null;
  minBid: number | null;
  auctionDate: string | null;
  yardName: string | null;
  yardState: string | null;
  titleState: string | null;
  saleStatus: string | null;
  fuel: string | null;
  drive: string | null;
  imageCount: number | null;
  detailEnriched: number;
  vin: string | null;
  lotUrl: string | null;
};

type Facet = { value: string; count: number };
type MileageBand = { value: string; label: string; count: number };

const COLS: { key: string; label: string; num?: boolean }[] = [
  { key: "lotNumber", label: "Lot" },
  { key: "auctionDate", label: "Auction" },
  { key: "year", label: "Year" },
  { key: "make", label: "Make" },
  { key: "model", label: "Model" },
  { key: "damage", label: "Damage" },
  { key: "odometerMiles", label: "Miles", num: true },
  { key: "currentBid", label: "Bid", num: true },
  { key: "retailValue", label: "Retail", num: true },
  { key: "yardState", label: "State" },
];

/** Sidebar sections, in the order a buyer usually narrows a search. */
const FACET_SECTIONS: { key: string; label: string; limit: number }[] = [
  { key: "make", label: "Make", limit: 12 },
  { key: "damage", label: "Primary damage", limit: 12 },
  { key: "saleStatus", label: "Sale type", limit: 8 },
  { key: "yardState", label: "Yard state", limit: 12 },
  { key: "fuel", label: "Fuel", limit: 8 },
  { key: "drive", label: "Drive", limit: 8 },
];

const fmtInt = (n: number | null) =>
  n === null || n === undefined ? "—" : new Intl.NumberFormat("en-US").format(n);
const money = (n: number | null) =>
  n === null || n === undefined
    ? "—"
    : "$" + new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(n);

/** Selected facet values, e.g. { damage: ["FRONT END"] }. */
type Sel = Record<string, string[]>;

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
  const [selLot, setSelLot] = useState<string | null>(null);

  const [sel, setSel] = useState<Sel>({});
  const [miles, setMiles] = useState<{ min: string; max: string }>({
    min: "",
    max: "",
  });
  const [bid, setBid] = useState<{ min: string; max: string }>({
    min: "",
    max: "",
  });

  const [facets, setFacets] = useState<Record<string, Facet[]>>({});
  const [mileageBands, setMileageBands] = useState<MileageBand[]>([]);
  const [showAll, setShowAll] = useState<Record<string, boolean>>({});

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQ(q);
      setPage(1);
    }, 320);
    return () => clearTimeout(t);
  }, [q]);

  // Facets load once; they only change when a sync runs.
  useEffect(() => {
    void (async () => {
      try {
        const r = await fetch("/api/facets");
        if (!r.ok) return;
        const d = await r.json();
        setFacets(d.facets ?? {});
        setMileageBands(d.mileage ?? []);
      } catch {
        /* sidebar is an aid; the table still works without it */
      }
    })();
  }, []);

  const activeCount = useMemo(
    () =>
      Object.values(sel).reduce((n, v) => n + v.length, 0) +
      (miles.min || miles.max ? 1 : 0) +
      (bid.min || bid.max ? 1 : 0),
    [sel, miles, bid]
  );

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
    for (const [k, vals] of Object.entries(sel)) {
      for (const v of vals) u.append(k, v);
    }
    if (miles.min) u.set("milesMin", miles.min);
    if (miles.max) u.set("milesMax", miles.max);
    if (bid.min) u.set("bidMin", bid.min);
    if (bid.max) u.set("bidMax", bid.max);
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
  }, [page, sort, dir, debouncedQ, enrichedOnly, sel, miles, bid]);

  useEffect(() => {
    void load();
  }, [load]);

  function toggle(facet: string, value: string) {
    setSel((s) => {
      const cur = s[facet] ?? [];
      const next = cur.includes(value)
        ? cur.filter((v) => v !== value)
        : [...cur, value];
      const out = { ...s };
      if (next.length) out[facet] = next;
      else delete out[facet];
      return out;
    });
    setPage(1);
  }

  function clearAll() {
    setSel({});
    setMiles({ min: "", max: "" });
    setBid({ min: "", max: "" });
    setPage(1);
  }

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
          style={{ width: 240 }}
        />
        <label className="chk">
          <input
            type="checkbox"
            checked={enrichedOnly}
            onChange={(e) => {
              setEnrichedOnly(e.target.checked);
              setPage(1);
            }}
          />
          Enriched only
        </label>
      </div>

      <div className="content">
        <div className="catalog">
          <aside className="facets">
            <div className="facets-head">
              <strong>Categories</strong>
              {activeCount > 0 && (
                <button className="linkbtn" onClick={clearAll}>
                  Clear {activeCount}
                </button>
              )}
            </div>

            <section>
              <div className="facet-title">Mileage</div>
              <div className="range">
                <input
                  inputMode="numeric"
                  placeholder="min"
                  value={miles.min}
                  onChange={(e) => {
                    setMiles((m) => ({ ...m, min: e.target.value }));
                    setPage(1);
                  }}
                />
                <span>–</span>
                <input
                  inputMode="numeric"
                  placeholder="max"
                  value={miles.max}
                  onChange={(e) => {
                    setMiles((m) => ({ ...m, max: e.target.value }));
                    setPage(1);
                  }}
                />
              </div>
              {mileageBands.map((b) => {
                const [lo, hi] = b.value.split("-");
                const on = miles.min === lo && miles.max === hi;
                return (
                  <button
                    key={b.value}
                    className={`facet ${on ? "on" : ""}`}
                    onClick={() => {
                      setMiles(on ? { min: "", max: "" } : { min: lo, max: hi });
                      setPage(1);
                    }}
                  >
                    <span>{b.label}</span>
                    <em>{fmtInt(b.count)}</em>
                  </button>
                );
              })}
            </section>

            <section>
              <div className="facet-title">Current bid</div>
              <div className="range">
                <input
                  inputMode="numeric"
                  placeholder="min $"
                  value={bid.min}
                  onChange={(e) => {
                    setBid((b) => ({ ...b, min: e.target.value }));
                    setPage(1);
                  }}
                />
                <span>–</span>
                <input
                  inputMode="numeric"
                  placeholder="max $"
                  value={bid.max}
                  onChange={(e) => {
                    setBid((b) => ({ ...b, max: e.target.value }));
                    setPage(1);
                  }}
                />
              </div>
            </section>

            {FACET_SECTIONS.map((s) => {
              const all = facets[s.key] ?? [];
              if (!all.length) return null;
              const expanded = showAll[s.key];
              const shown = expanded ? all : all.slice(0, s.limit);
              const chosen = sel[s.key] ?? [];
              return (
                <section key={s.key}>
                  <div className="facet-title">{s.label}</div>
                  {shown.map((f) => {
                    const on = chosen.includes(f.value);
                    return (
                      <button
                        key={f.value}
                        className={`facet ${on ? "on" : ""}`}
                        onClick={() => toggle(s.key, f.value)}
                        title={f.value}
                      >
                        <span>{f.value}</span>
                        <em>{fmtInt(f.count)}</em>
                      </button>
                    );
                  })}
                  {all.length > s.limit && (
                    <button
                      className="linkbtn more"
                      onClick={() =>
                        setShowAll((x) => ({ ...x, [s.key]: !expanded }))
                      }
                    >
                      {expanded ? "Show less" : `Show all ${all.length}`}
                    </button>
                  )}
                </section>
              );
            })}
          </aside>

          <main style={{ minWidth: 0, flex: 1 }}>
            <div className="resultbar">
              <span>
                {loading ? "Loading…" : `${fmtInt(total)} lots`}
                {activeCount > 0 && <span className="muted"> · filtered</span>}
              </span>
              <div className="spacer" />
              {activeCount > 0 && (
                <button className="btn" onClick={clearAll}>
                  Clear filters
                </button>
              )}
            </div>

            {err && <div className="card" style={{ color: "var(--bad)" }}>{err}</div>}

            <div className="card" style={{ padding: 0, overflow: "auto" }}>
              <table>
                <thead>
                  <tr>
                    {COLS.map((c) => (
                      <th
                        key={c.key}
                        onClick={() => clickSort(c.key)}
                        style={{ cursor: "pointer", whiteSpace: "nowrap" }}
                      >
                        {c.label}
                        {sort === c.key && (dir === "asc" ? " ↑" : " ↓")}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr
                      key={r.lotNumber}
                      onClick={() => setSelLot(r.lotNumber)}
                      style={{ cursor: "pointer" }}
                    >
                      <td className="mono">{r.lotNumber}</td>
                      <td>{r.auctionDate ?? "—"}</td>
                      <td>{r.year ?? "—"}</td>
                      <td>{r.make ?? "—"}</td>
                      <td>{r.model ?? "—"}</td>
                      <td>{r.damage ?? "—"}</td>
                      <td className="muted">
                        {r.odometerMiles !== null
                          ? fmtInt(r.odometerMiles)
                          : (r.odometer ?? "—")}
                      </td>
                      <td style={{ textAlign: "right" }}>{money(r.currentBid)}</td>
                      <td style={{ textAlign: "right" }} className="muted">
                        {money(r.retailValue)}
                      </td>
                      <td>{r.yardState ?? "—"}</td>
                    </tr>
                  ))}
                  {!loading && !rows.length && (
                    <tr>
                      <td colSpan={COLS.length} className="muted" style={{ padding: 20 }}>
                        No lots match these categories.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="pager">
              <button
                className="btn"
                disabled={page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                Prev
              </button>
              <span className="muted">
                {fmtInt(start)}–{fmtInt(end)} of {fmtInt(total)}
              </span>
              <button
                className="btn"
                disabled={page >= pages || loading}
                onClick={() => setPage((p) => p + 1)}
              >
                Next
              </button>
            </div>
          </main>
        </div>
      </div>
      {selLot && <LotDrawer lotNumber={selLot} onClose={() => setSelLot(null)} />}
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
