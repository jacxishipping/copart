"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  IconArrowDown,
  IconArrowUp,
  IconCheck,
  IconDownload,
  IconExternal,
  IconSearch,
  IconStar,
  IconX,
} from "@/components/icons";
import { Alert, Drawer, EmptyState, SkeletonRows } from "@/components/ui";
import { ago, fmtInt, money, orDash, stamp } from "@/lib/format";
import { FACET_FIELDS } from "@/lib/lot-fields";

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
  images: unknown;
  detailEnriched: number;
  vin: string | null;
  lotUrl: string | null;
};

type Facet = { value: string; count: number };
type MileageBand = { value: string; label: string; count: number };

const COLS: {
  key: string;
  label: string;
  num?: boolean;
  width?: string;
}[] = [
  { key: "thumb", label: "", width: "56px" },
  { key: "lotNumber", label: "Lot", width: "112px" },
  { key: "auctionDate", label: "Auction", width: "104px" },
  { key: "year", label: "Year", width: "68px" },
  { key: "make", label: "Make", width: "124px" },
  { key: "model", label: "Model" },
  { key: "damage", label: "Damage", width: "132px" },
  { key: "odometerMiles", label: "Miles", num: true, width: "94px" },
  { key: "currentBid", label: "Bid", num: true, width: "92px" },
  { key: "retailValue", label: "Retail", num: true, width: "92px" },
  { key: "yardState", label: "State", width: "64px" },
];

/** Sidebar sections, in the order a buyer usually narrows a search. */
const FACET_SECTIONS: { key: string; label: string; limit: number }[] = [
  { key: "make", label: "Make", limit: 10 },
  { key: "damage", label: "Primary damage", limit: 10 },
  { key: "saleStatus", label: "Sale type", limit: 6 },
  { key: "yardState", label: "Yard state", limit: 10 },
  { key: "fuel", label: "Fuel", limit: 6 },
  { key: "drive", label: "Drive", limit: 6 },
];

/** Selected facet values, e.g. { damage: ["FRONT END"] }. */
type Sel = Record<string, string[]>;

/** Copart CDN URLs expire, so a broken image is expected, not exceptional. */
function Thumb({ images, alt }: { images: unknown; alt: string }) {
  const url = useMemo(() => {
    if (!Array.isArray(images)) return null;
    const first = images.find((x) => typeof x === "string" || x?.url || x?.src);
    if (!first) return null;
    return typeof first === "string" ? first : first?.url ?? first?.src ?? null;
  }, [images]);

  const [failed, setFailed] = useState(false);
  if (!url || failed) {
    return (
      <span className="thumb thumb-empty" aria-hidden="true">
        <IconX size={12} />
      </span>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      className="thumb"
      src={url}
      alt={alt}
      loading="lazy"
      onError={() => setFailed(true)}
    />
  );
}

export default function CatalogPage() {
  const [rows, setRows] = useState<Row[]>([]);
  const [total, setTotal] = useState(0);
  const [pages, setPages] = useState(1);
  const [page, setPage] = useState(1);
  const [facetsOpen, setFacetsOpen] = useState(true);
  // Stacked layouts put 52 facet rows above the results; start collapsed there.
  useEffect(() => {
    if (window.matchMedia("(max-width: 1080px)").matches) setFacetsOpen(false);
  }, []);
  const [sort, setSort] = useState("scrapedAt");
  const [dir, setDir] = useState<"asc" | "desc">("desc");
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [enrichedOnly, setEnrichedOnly] = useState(false);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [selLot, setSelLot] = useState<string | null>(null);

  const [sel, setSel] = useState<Sel>({});
  const [miles, setMiles] = useState({ min: "", max: "" });
  const [bid, setBid] = useState({ min: "", max: "" });

  const [facets, setFacets] = useState<Record<string, Facet[]>>({});
  const [mileageBands, setMileageBands] = useState<MileageBand[]>([]);
  const [showAll, setShowAll] = useState<Record<string, boolean>>({});

  // One request per page visit, not one per opened drawer. The drawer is opened
  // repeatedly, so a per-open fetch was an N+1 that also flashed the wrong state.
  const [watchedSet, setWatchedSet] = useState<Set<string>>(new Set());
  useEffect(() => {
    let alive = true;
    fetch("/api/watches", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { watches: [] }))
      .then((d) => {
        if (!alive) return;
        setWatchedSet(
          new Set((d.watches ?? []).map((w: { lotNumber: string }) => w.lotNumber))
        );
      })
      .catch(() => {
        /* watch state is an enhancement; the catalog works without it */
      });
    return () => {
      alive = false;
    };
  }, []);

  const [saved, setSaved] = useState<
    { id: string; name: string; filters: Record<string, string | string[]> }[]
  >([]);
  const [savingName, setSavingName] = useState<string | null>(null);

  const searchRef = useRef<HTMLInputElement>(null);

  // Deep links: /lots?lot=123 opens that lot, so a specific car is shareable.
  const router = useRouter();
  const searchParams = useSearchParams();
  const linkedLot = searchParams.get("lot");

  useEffect(() => {
    if (linkedLot) setSelLot(linkedLot);
  }, [linkedLot]);

  // Keep the URL in step with the open drawer without a full navigation.
  const openLot = useCallback(
    (lotNumber: string) => {
      setSelLot(lotNumber);
      const next = new URLSearchParams(searchParams.toString());
      next.set("lot", lotNumber);
      router.replace(`/lots?${next.toString()}`, { scroll: false });
    },
    [router, searchParams]
  );

  const closeLot = useCallback(() => {
    setSelLot(null);
    const next = new URLSearchParams(searchParams.toString());
    next.delete("lot");
    const qs = next.toString();
    router.replace(qs ? `/lots?${qs}` : "/lots", { scroll: false });
  }, [router, searchParams]);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQ(q);
      setPage(1);
    }, 320);
    return () => clearTimeout(t);
  }, [q]);

  // "/" focuses search, the habit from every other data tool.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement)?.tagName;
      if (e.key === "/" && tag !== "INPUT" && tag !== "TEXTAREA") {
        e.preventDefault();
        searchRef.current?.focus();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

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

  useEffect(() => {
    void (async () => {
      try {
        const r = await fetch("/api/searches", { cache: "no-store" });
        if (!r.ok) return;
        const d = await r.json();
        setSaved(d.searches ?? []);
      } catch {
        /* saved searches are a convenience; the table still works without them */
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

  /** Every active filter as query params, minus pagination. */
  const filterParams = useCallback(() => {
    const u = new URLSearchParams({ sort, dir });
    if (debouncedQ) u.set("q", debouncedQ);
    if (enrichedOnly) u.set("enriched", "1");
    for (const [k, vals] of Object.entries(sel)) {
      for (const v of vals) u.append(k, v);
    }
    if (miles.min) u.set("milesMin", miles.min);
    if (miles.max) u.set("milesMax", miles.max);
    if (bid.min) u.set("bidMin", bid.min);
    if (bid.max) u.set("bidMax", bid.max);
    return u;
  }, [sort, dir, debouncedQ, enrichedOnly, sel, miles, bid]);

  const load = useCallback(async () => {
    setLoading(true);
    setErr(null);
    const u = filterParams();
    u.set("page", String(page));
    u.set("perPage", "50");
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
  }, [page, filterParams]);

  /** Same filters as the table, so an export matches what is on screen. */
  /** Serialise current filters to the flat object the API stores. */
  function currentFilters() {
    const out: Record<string, string | string[]> = {};
    for (const [k, v] of filterParams().entries()) {
      const prev = out[k];
      if (prev === undefined) out[k] = v;
      else if (Array.isArray(prev)) prev.push(v);
      else out[k] = [prev, v];
    }
    return out;
  }

  async function saveSearch() {
    const name = (savingName ?? "").trim();
    if (!name) return;
    try {
      const r = await fetch("/api/searches", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, filters: currentFilters() }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "Could not save");
      setSaved((s) => [d.search, ...s]);
      setSavingName(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not save");
    }
  }

  async function deleteSearch(id: string) {
    try {
      const r = await fetch(`/api/searches?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (!r.ok) return;
      setSaved((s) => s.filter((x) => x.id !== id));
    } catch {
      /* leave it in place; a retry is harmless */
    }
  }

  /** Re-apply a saved search's filters to this catalog. */
  function applySearch(filters: Record<string, string | string[]>) {
    const nextSel: Sel = {};
    let nextMiles = { min: "", max: "" };
    let nextBid = { min: "", max: "" };
    const arr = (v: string | string[]) => (Array.isArray(v) ? v : [v]);
    for (const [k, v] of Object.entries(filters)) {
      if (k === "q") {
        setQ(String(v));
        setDebouncedQ(String(v));
      } else if (k === "enriched") {
        setEnrichedOnly(String(v) === "1");
      } else if (k === "sort") {
        setSort(String(v));
      } else if (k === "dir") {
        setDir(String(v) === "asc" ? "asc" : "desc");
      } else if (k === "milesMin") nextMiles = { ...nextMiles, min: String(v) };
      else if (k === "milesMax") nextMiles = { ...nextMiles, max: String(v) };
      else if (k === "bidMin") nextBid = { ...nextBid, min: String(v) };
      else if (k === "bidMax") nextBid = { ...nextBid, max: String(v) };
      // Everything else is a facet with the same allowlist as the API.
      else if (Object.hasOwn(FACET_FIELDS, k)) nextSel[k] = arr(v).map(String);
    }
    setSel(nextSel);
    setMiles(nextMiles);
    setBid(nextBid);
    setPage(1);
  }

  const exportHref = useMemo(
    () => `/api/lots/export?${filterParams().toString()}`,
    [filterParams]
  );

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
      setDir(key === "odometerMiles" || key === "currentBid" ? "desc" : "asc");
    }
    setPage(1);
  }

  const start = total === 0 ? 0 : (page - 1) * 50 + 1;
  const end = Math.min(page * 50, total);

  /** Chips describe exactly what is filtering the table, and undo it. */
  const chips: { label: string; onRemove: () => void }[] = [];
  for (const [facet, vals] of Object.entries(sel)) {
    const label =
      FACET_SECTIONS.find((s) => s.key === facet)?.label ??
      facet.replace(/^\w/, (c) => c.toUpperCase());
    for (const v of vals) {
      chips.push({
        label: `${label}: ${v}`,
        onRemove: () => toggle(facet, v),
      });
    }
  }
  if (miles.min || miles.max) {
    chips.push({
      label: `Miles: ${miles.min || "0"}–${miles.max || "∞"}`,
      onRemove: () => {
        setMiles({ min: "", max: "" });
        setPage(1);
      },
    });
  }
  if (bid.min || bid.max) {
    chips.push({
      label: `Bid: $${bid.min || "0"}–$${bid.max || "∞"}`,
      onRemove: () => {
        setBid({ min: "", max: "" });
        setPage(1);
      },
    });
  }
  if (debouncedQ) {
    chips.push({
      label: `Search: ${debouncedQ}`,
      onRemove: () => {
        setQ("");
        setDebouncedQ("");
        setPage(1);
      },
    });
  }

  return (
    <>
      <div className="topbar">
        <h1>Catalog</h1>
        <span className="badge neutral plain" style={{ marginLeft: -2 }}>
          {fmtInt(total)}
        </span>
        <div className="spacer" />
        <div className="search" style={{ width: "min(300px, 42vw)" }}>
          <IconSearch size={15} />
          <input
            ref={searchRef}
            placeholder="Lot, VIN, make, model…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="Search lots"
            title="Search (press /)"
          />
          {q && (
            <button
              className="btn ghost icon"
              style={{
                position: "absolute",
                right: 2,
                width: 26,
                minHeight: 26,
              }}
              onClick={() => setQ("")}
              aria-label="Clear search"
            >
              <IconX size={13} />
            </button>
          )}
        </div>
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
        <a className="btn ghost sm" href={exportHref} download>
          <IconDownload size={14} />
          Export CSV
        </a>

        {/* Save / recall filter sets. Same serializer as the table and export. */}
        {savingName === null ? (
          <button
            className="btn ghost sm"
            onClick={() => setSavingName("")}
            disabled={activeCount === 0 && !debouncedQ}
            title={
              activeCount === 0 && !debouncedQ
                ? "Set a filter or search first"
                : "Save these filters"
            }
          >
            <IconStar size={14} />
            Save search
          </button>
        ) : (
          <span className="savebar">
            <input
              className="input sm"
              autoFocus
              placeholder="Name this search"
              value={savingName}
              maxLength={80}
              onChange={(e) => setSavingName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void saveSearch();
                if (e.key === "Escape") setSavingName(null);
              }}
            />
            <button className="btn sm" onClick={() => void saveSearch()}>
              Save
            </button>
            <button className="btn ghost sm" onClick={() => setSavingName(null)}>
              Cancel
            </button>
          </span>
        )}
      </div>

      {saved.length > 0 && (
        <div className="savedbar" aria-label="Saved searches">
          <span className="faint" style={{ fontSize: 11 }}>
            Saved
          </span>
          {saved.map((sv) => (
            <span key={sv.id} className="pill">
              <button
                className="pillmain"
                onClick={() => applySearch(sv.filters)}
                title="Apply these filters"
              >
                {sv.name}
              </button>
              <button
                className="pillx"
                onClick={() => void deleteSearch(sv.id)}
                aria-label={`Delete saved search ${sv.name}`}
                title="Delete"
              >
                <IconX size={11} />
              </button>
            </span>
          ))}
        </div>
      )}

      <div className="content">
        <div className="catalog">
          <aside className="facets" aria-label="Filters">
            <div className="facets-head">
              <strong>Filters</strong>
              {activeCount > 0 ? (
                <span className="facet-badge">{activeCount}</span>
              ) : (
                <span className="faint" style={{ fontSize: 11 }}>
                  none
                </span>
              )}
              <div style={{ flex: 1 }} />
              {activeCount > 0 && (
                <button className="linkbtn" onClick={clearAll}>
                  Clear all
                </button>
              )}
              <button
                className="facet-toggle linkbtn"
                onClick={() => setFacetsOpen((v) => !v)}
                aria-expanded={facetsOpen}
                aria-controls="facets-body"
              >
                {facetsOpen ? "Hide" : "Show"}
              </button>
            </div>

            <div
              className="facets-body"
              id="facets-body"
              data-open={facetsOpen ? "true" : "false"}
            >
              <section>
                <div className="facet-title">
                  Mileage
                  {(miles.min || miles.max) && <span className="facet-badge">1</span>}
                </div>
                <div className="range">
                  <input
                    inputMode="numeric"
                    placeholder="min"
                    aria-label="Minimum mileage"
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
                    aria-label="Maximum mileage"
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
                      aria-pressed={on}
                    >
                      <span className="box">
                        <IconCheck />
                      </span>
                      <span className="label">{b.label}</span>
                      <em>{fmtInt(b.count)}</em>
                    </button>
                  );
                })}
              </section>

              <section>
                <div className="facet-title">
                  Current bid
                  {(bid.min || bid.max) && <span className="facet-badge">1</span>}
                </div>
                <div className="range">
                  <input
                    inputMode="numeric"
                    placeholder="min $"
                    aria-label="Minimum bid"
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
                    aria-label="Maximum bid"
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
                    <div className="facet-title">
                      {s.label}
                      {chosen.length > 0 && (
                        <span className="facet-badge">{chosen.length}</span>
                      )}
                    </div>
                    {shown.map((f) => {
                      const on = chosen.includes(f.value);
                      return (
                        <button
                          key={f.value}
                          className={`facet ${on ? "on" : ""}`}
                          onClick={() => toggle(s.key, f.value)}
                          aria-pressed={on}
                          title={f.value}
                        >
                          <span className="box">
                            <IconCheck />
                          </span>
                          <span className="label">{f.value}</span>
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
                        {expanded
                          ? "Show less"
                          : `Show all ${all.length}`}
                      </button>
                    )}
                  </section>
                );
              })}
            </div>
          </aside>

          <main style={{ minWidth: 0 }}>
            <div className="resultbar">
              <span>
                {loading ? (
                  <span className="faint">Loading…</span>
                ) : (
                  <>
                    <span className="count">{fmtInt(total)}</span>{" "}
                    <span className="muted">
                      {total === 1 ? "lot" : "lots"}
                      {activeCount > 0 && " matching"}
                    </span>
                  </>
                )}
              </span>
              <div className="spacer" />
              <div className="pager" style={{ margin: 0 }}>
                <button
                  className="btn sm"
                  disabled={page <= 1 || loading}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  Prev
                </button>
                <span className="range-text">
                  {fmtInt(start)}–{fmtInt(end)}
                </span>
                <button
                  className="btn sm"
                  disabled={page >= pages || loading}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Next
                </button>
              </div>
            </div>

            {chips.length > 0 && (
              <div className="chips">
                {chips.map((c, i) => (
                  <span className="chip" key={i}>
                    <span title={c.label}>{c.label}</span>
                    <button onClick={c.onRemove} aria-label={`Remove ${c.label}`}>
                      <IconX size={11} />
                    </button>
                  </span>
                ))}
              </div>
            )}

            {err && (
              <div style={{ marginBottom: 12 }}>
                <Alert tone="err">{err}</Alert>
              </div>
            )}

            <div className="tablecard">
              <div className="tablescroll">
                <table>
                  <thead>
                    <tr>
                      {COLS.map((c) => (
                        <th
                          key={c.key}
                          className="sortable"
                          onClick={() => clickSort(c.key)}
                          aria-sort={
                            sort === c.key
                              ? dir === "asc"
                                ? "ascending"
                                : "descending"
                              : "none"
                          }
                          style={{ width: c.width }}
                          title={`Sort by ${c.label}`}
                        >
                          <span className={c.num ? "right" : undefined}>
                            {c.label}
                          </span>
                          <span className="sort-ind" aria-hidden="true">
                            {sort === c.key ? (
                              dir === "asc" ? (
                                <IconArrowUp size={11} />
                              ) : (
                                <IconArrowDown size={11} />
                              )
                            ) : (
                              <IconArrowDown size={11} />
                            )}
                          </span>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {loading && !rows.length && (
                      <SkeletonRows rows={10} cols={COLS.length} />
                    )}
                    {rows.map((r) => (
                      <tr
                        key={r.lotNumber}
                        className="clickable"
                        tabIndex={0}
                        onClick={() => openLot(r.lotNumber)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            openLot(r.lotNumber);
                          }
                        }}
                      >
                        <td>
                          <Thumb
                            images={r.images}
                            alt={[r.year, r.make, r.model].filter(Boolean).join(" ")}
                          />
                        </td>
                        <td className="mono">{r.lotNumber}</td>
                        <td className={r.auctionDate ? undefined : "cell-empty"}>
                          {orDash(r.auctionDate)}
                        </td>
                        <td className={r.year ? undefined : "cell-empty"}>
                          {orDash(r.year)}
                        </td>
                        <td className={r.make ? undefined : "cell-empty"}>
                          {orDash(r.make)}
                        </td>
                        <td className={r.model ? undefined : "cell-empty"}>
                          {orDash(r.model)}
                        </td>
                        <td className={r.damage ? undefined : "cell-empty"}>
                          {orDash(r.damage)}
                        </td>
                        <td
                          className={r.odometerMiles === null ? "cell-empty" : undefined}
                          style={{ textAlign: "right" }}
                          title={r.odometer ?? undefined}
                        >
                          {r.odometerMiles !== null
                            ? fmtInt(r.odometerMiles)
                            : (r.odometer ?? "—")}
                        </td>
                        <td style={{ textAlign: "right" }}>
                          {r.currentBid === null ? (
                            <span className="cell-empty">—</span>
                          ) : (
                            money(r.currentBid)
                          )}
                        </td>
                        <td style={{ textAlign: "right" }} className="muted">
                          {money(r.retailValue)}
                        </td>
                        <td className={r.yardState ? undefined : "cell-empty"}>
                          {orDash(r.yardState)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                {!loading && !rows.length && !err && (
                  <EmptyState
                    title="No lots match these filters"
                    hint={
                      activeCount > 0
                        ? "Remove a filter or widen the range to see more."
                        : "The catalog is empty. Run a crawl from the Jobs page."
                    }
                    action={
                      activeCount > 0 ? (
                        <button className="btn sm" onClick={clearAll}>
                          Clear all filters
                        </button>
                      ) : undefined
                    }
                  />
                )}
              </div>
            </div>

            <div className="pager">
              <span className="range-text">
                Page {page} of {pages}
              </span>
              <div className="spacer" style={{ flex: 1 }} />
              <button
                className="btn sm"
                disabled={page <= 1 || loading}
                onClick={() => setPage(1)}
              >
                First
              </button>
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
              <button
                className="btn sm"
                disabled={page >= pages || loading}
                onClick={() => setPage(pages)}
              >
                Last
              </button>
            </div>
          </main>
        </div>
      </div>

      {selLot && (
        <LotDrawer
          lotNumber={selLot}
          onClose={closeLot}
          watched={watchedSet.has(selLot)}
          onWatchChange={(on) =>
            setWatchedSet((prev) => {
              const next = new Set(prev);
              if (on) next.add(selLot);
              else next.delete(selLot);
              return next;
            })
          }
        />
      )}
    </>
  );
}

/* ------------------------------------------------------------------ drawer */

function LotDrawer({
  lotNumber,
  onClose,
  watched,
  onWatchChange,
}: {
  lotNumber: string;
  onClose: () => void;
  watched: boolean;
  onWatchChange: (on: boolean) => void;
}) {
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [watchBusy, setWatchBusy] = useState(false);
  const [lightbox, setLightbox] = useState<number | null>(null);

  async function toggleWatch() {
    setWatchBusy(true);
    try {
      if (watched) {
        const r = await fetch(
          `/api/watches?lot=${encodeURIComponent(lotNumber)}`,
          { method: "DELETE" }
        );
        if (!r.ok) throw new Error("Could not unwatch");
        onWatchChange(false);
      } else {
        const r = await fetch("/api/watches", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ lotNumber }),
        });
        if (!r.ok) {
          const j = await r.json().catch(() => ({}));
          throw new Error(j.error ?? "Could not watch");
        }
        onWatchChange(true);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : "error");
    } finally {
      setWatchBusy(false);
    }
  }

  useEffect(() => {
    let alive = true;
    setData(null);
    setErr(null);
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

  const imgs = useMemo<string[]>(() => {
    const raw = data?.lot?.images;
    if (!Array.isArray(raw)) return [];
    return raw
      .map((x: any) => (typeof x === "string" ? x : x?.url ?? x?.src))
      .filter(Boolean)
      // A few lots repeat the same photo; showing it twice reads as a bug.
      .filter((u: string, i: number, all: string[]) => all.indexOf(u) === i)
      // Real listings top out around 36 photos; the old 24 cap silently hid
      // some, which the lightbox counter made visible ("3 / 24" vs Images 36).
      .slice(0, 60);
  }, [data]);

  const L = data?.lot;
  const title = L
    ? `${L.year ?? ""} ${L.make ?? ""} ${L.model ?? ""}`.trim() || lotNumber
    : lotNumber;

  const veh = L
    ? [L.trim, L.bodyStyle, L.engine, L.drive, L.fuel, L.color]
        .filter(Boolean)
        .join(" · ")
    : "";

  return (
    <Drawer
      title={title}
      sub={
        <>
          <span className="mono">Lot {lotNumber}</span>
          {veh && <> · {veh}</>}
        </>
      }
      onClose={onClose}
    >
      {err && (
        <div style={{ marginTop: 16 }}>
          <Alert tone="err">{err}</Alert>
        </div>
      )}

      {!L && !err && (
        <div style={{ marginTop: 20 }} className="stack">
          <span className="sk w-70" style={{ height: 14 }} />
          <span className="sk w-40" style={{ height: 14 }} />
          <span className="sk w-70" style={{ height: 14 }} />
          <span className="sk w-40" style={{ height: 14 }} />
        </div>
      )}

      {L && (
        <>
          <div className="drawer-actions">
            <button
              type="button"
              className={watched ? "btn sm" : "btn ghost sm"}
              onClick={() => void toggleWatch()}
              disabled={watchBusy}
            >
              <IconStar size={14} />
              {watched ? "Watching" : "Watch lot"}
            </button>
            {L.lotUrl && (
              <a
                className="btn ghost sm"
                href={L.lotUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                <IconExternal size={14} />
                Copart
              </a>
            )}
            <button
              type="button"
              className="btn ghost sm"
              onClick={() => {
                void navigator.clipboard?.writeText(
                  `${window.location.origin}/lots?lot=${encodeURIComponent(lotNumber)}`
                );
              }}
            >
              Copy link
            </button>
          </div>

          {/* Price summary reads first: it is the decision variable. */}
          <div
            className="kpis"
            style={{ marginTop: 16, marginBottom: 6, gridTemplateColumns: "repeat(3, 1fr)" }}
          >
            <div className="kpi" style={{ padding: "10px 12px" }}>
              <div className="l">Current bid</div>
              <div className="v" style={{ fontSize: 19 }}>
                {money(L.currentBid)}
              </div>
            </div>
            <div className="kpi" style={{ padding: "10px 12px" }}>
              <div className="l">Retail</div>
              <div className="v" style={{ fontSize: 19 }}>
                {money(L.retailValue)}
              </div>
            </div>
            <div className="kpi" style={{ padding: "10px 12px" }}>
              <div className="l">Buy now</div>
              <div className="v" style={{ fontSize: 19 }}>
                {money(L.buyNow)}
              </div>
            </div>
          </div>

          <div className="section-title">Vehicle</div>
          <dl className="kv">
            <dt>VIN</dt>
            <dd className="mono">{orDash(L.vin)}</dd>
            <dt>Trim</dt>
            <dd>{orDash(L.trim)}</dd>
            <dt>Body</dt>
            <dd>{orDash(L.bodyStyle)}</dd>
            <dt>Engine</dt>
            <dd>{orDash(L.engine)}</dd>
            <dt>Drive</dt>
            <dd>{orDash(L.drive)}</dd>
            <dt>Transmission</dt>
            <dd>{orDash(L.transmission)}</dd>
            <dt>Fuel</dt>
            <dd>{orDash(L.fuel)}</dd>
            <dt>Color</dt>
            <dd>{orDash(L.color)}</dd>
            <dt>Odometer</dt>
            <dd>
              {L.odometerMiles !== null && L.odometerMiles !== undefined
                ? `${fmtInt(L.odometerMiles)} mi`
                : orDash(L.odometer)}
            </dd>
          </dl>

          <div className="section-title">Auction</div>
          <dl className="kv">
            <dt>Date</dt>
            <dd>{orDash(L.auctionDate)}</dd>
            <dt>Yard</dt>
            <dd>{orDash(L.yardName)}</dd>
            <dt>State</dt>
            <dd>{orDash(L.yardState)}</dd>
            <dt>Title</dt>
            <dd>
              {orDash(L.titleType)} / {orDash(L.titleState)}
            </dd>
            <dt>Damage</dt>
            <dd>
              {orDash(L.damage)}
              {L.secondaryDamage ? ` / ${L.secondaryDamage}` : ""}
            </dd>
            <dt>Condition</dt>
            <dd>{orDash(L.condition)}</dd>
            <dt>Min bid</dt>
            <dd>{money(L.minBid)}</dd>
            <dt>Bid status</dt>
            <dd>{orDash(L.bidStatus)}</dd>
            <dt>Sale status</dt>
            <dd>{orDash(L.saleStatus)}</dd>
            <dt>Seller</dt>
            <dd>{orDash(L.seller)}</dd>
            <dt>Scraped</dt>
            <dd className="muted">{ago(L.scrapedAt)}</dd>
          </dl>

          <div className="section-title">
            {/* Use the list length so the heading and the viewer counter agree;
                imageCount is the scraper's own tally and can disagree. */}
            Images ({imgs.length || (L.imageCount ?? 0)})
          </div>
          {imgs.length === 0 ? (
            <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>
              No images stored. Run detail enrichment to fetch them.
            </p>
          ) : (
            <div className="gallery">
              {imgs.map((u, i) => (
                <button
                  key={i}
                  type="button"
                  className="gallery-cell"
                  onClick={() => setLightbox(i)}
                  title="View larger"
                  aria-label={`Open photo ${i + 1} of ${imgs.length}`}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={u}
                    alt={`Vehicle photo ${i + 1}`}
                    loading="lazy"
                    decoding="async"
                    onError={(e) => {
                      const el = e.currentTarget;
                      el.style.display = "none";
                      el.parentElement?.classList.add("img-broken");
                      if (el.parentElement) {
                        el.parentElement.dataset.label = "Photo unavailable";
                      }
                    }}
                  />
                </button>
              ))}
            </div>
          )}

          {lightbox !== null && imgs.length > 0 && (
            <Lightbox
              images={imgs}
              index={lightbox}
              title={title}
              onIndex={setLightbox}
              onClose={() => setLightbox(null)}
            />
          )}

          {data?.bids?.length > 0 && (
            <>
              <div className="section-title">Bid history</div>
              <div className="tablecard">
                <table>
                  <thead>
                    <tr>
                      <th>When</th>
                      <th className="right">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.bids.map((b: any, i: number) => (
                      <tr key={i}>
                        <td className="muted">{stamp(b.ts)}</td>
                        <td className="right">{money(b.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {L.lotUrl && (
            <p style={{ marginTop: 18 }}>
              <a
                href={L.lotUrl}
                target="_blank"
                rel="noreferrer noopener"
                style={{ display: "inline-flex", alignItems: "center", gap: 5 }}
              >
                Open on Copart <IconExternal size={13} />
              </a>
            </p>
          )}
        </>
      )}
    </Drawer>
  );
}

/* ---------------------------------------------------------------- lightbox */

/**
 * Full-size photo viewer for the lot drawer.
 *
 * The thumbnails are a 24-up grid, which is unreadable as a way to inspect a
 * vehicle; this shows one photo large with the rest one step away.
 */
function Lightbox({
  images,
  index,
  title,
  onIndex,
  onClose,
}: {
  images: string[];
  index: number;
  title: string;
  onIndex: (i: number) => void;
  onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const restore = useRef<HTMLElement | null>(null);
  const [zoom, setZoom] = useState(false);

  const count = images.length;
  const go = useCallback(
    (d: number) => {
      // Wrap around: browsing a photo set should not dead-end at either edge.
      onIndex((index + d + count) % count);
    },
    [index, count, onIndex]
  );

  useEffect(() => {
    restore.current = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    function onKey(e: KeyboardEvent) {
      // The drawer beneath also listens for Escape; stop it closing the lot
      // when the user only meant to dismiss the photo.
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        e.stopPropagation();
        go(1);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        e.stopPropagation();
        go(-1);
      } else if (e.key === "Tab") {
        const items = box.current?.querySelectorAll<HTMLElement>("button");
        if (!items || items.length === 0) return;
        const first = items[0];
        const last = items[items.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey && (active === first || !box.current?.contains(active))) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    }
    // Capture phase so the drawer's handler does not act first.
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      document.body.style.overflow = prev;
      restore.current?.focus?.();
    };
  }, [go, onClose]);

  // A different photo is not zoomed.
  useEffect(() => setZoom(false), [index]);

  const src = images[index];

  return (
    <div
      className="lb-backdrop"
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
      role="presentation"
    >
      <div
        className="lb"
        role="dialog"
        aria-modal="true"
        aria-label={`${title}, photo ${index + 1} of ${count}`}
        ref={box}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="lb-bar">
          <span className="lb-count">
            {index + 1} <span className="faint">/ {count}</span>
          </span>
          <div style={{ flex: 1 }} />
          <button
            className="lb-btn"
            onClick={() => setZoom((z) => !z)}
            aria-pressed={zoom}
            title={zoom ? "Fit to screen" : "Actual size"}
          >
            {zoom ? "Fit" : "Zoom"}
          </button>
          <a
            className="lb-btn"
            href={src}
            target="_blank"
            rel="noreferrer noopener"
            title="Open original"
          >
            <IconExternal size={14} />
          </a>
          <button
            className="lb-btn"
            onClick={onClose}
            aria-label="Close photos"
            title="Close (Esc)"
            ref={closeRef}
          >
            <IconX size={16} />
          </button>
        </div>

        <div className={`lb-stage${zoom ? " zoomed" : ""}`}>
          {count > 1 && (
            <button
              className="lb-nav prev"
              onClick={() => go(-1)}
              aria-label="Previous photo"
              title="Previous (←)"
            >
              ‹
            </button>
          )}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            key={src}
            src={src}
            alt={`${title}, photo ${index + 1}`}
            className="lb-img"
            onClick={() => setZoom((z) => !z)}
          />
          {count > 1 && (
            <button
              className="lb-nav next"
              onClick={() => go(1)}
              aria-label="Next photo"
              title="Next (→)"
            >
              ›
            </button>
          )}
        </div>

        {count > 1 && (
          <div className="lb-strip" role="tablist" aria-label="Photos">
            {images.map((u, i) => (
              <button
                key={i}
                role="tab"
                aria-selected={i === index}
                className={`lb-thumb${i === index ? " on" : ""}`}
                onClick={() => onIndex(i)}
                title={`Photo ${i + 1}`}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={u} alt="" loading="lazy" decoding="async" />
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
