"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  IconArrowDown,
  IconArrowUp,
  IconBell,
  IconCheck,
  IconDownload,
  IconExternal,
  IconSearch,
  IconStar,
  IconX,
} from "@/components/icons";
import { Clock, Columns3, Filter, LayoutGrid, Table2 } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/shell";
import { GeistCopyButton, GeistPopover, GeistSwitch } from "@/components/geist/controls";
import { Kbd } from "@/components/geist/primitives";
import { Alert, Drawer, EmptyState, SkeletonRows } from "@/components/ui";
import { ago, day, fmtInt, money, orDash, stamp } from "@/lib/format";
import { FACET_FIELDS } from "@/lib/lot-fields";
import {
  AiAnalysisPanel,
  FeeCalculatorPanel,
  LotQuickActions,
  MarketCompsPanel,
  VinDecodePanel,
  type InspectorTab,
} from "@/components/lot-inspector-tabs";

function auctionCountdown(raw: string | null): { label: string; tone: "ok" | "warn" | "err" | "neutral" } | null {
  if (!raw) return null;
  const ts = Date.parse(raw);
  if (!Number.isFinite(ts)) return null;
  const diffMin = Math.round((ts - Date.now()) / 60_000);
  if (diffMin < -180) return null;
  if (diffMin <= 0) return { label: "Live / Closing", tone: "err" };
  if (diffMin <= 90) return { label: `In ${diffMin}m`, tone: "warn" };
  const hrs = Math.round(diffMin / 60);
  if (hrs <= 24) return { label: `In ${hrs}h`, tone: "ok" };
  const days = Math.round(hrs / 24);
  if (days <= 7) return { label: `In ${days}d`, tone: "neutral" };
  return null;
}

function firstImageUrl(images: unknown): string | null {
  if (!Array.isArray(images)) return null;
  const first = images.find((x) => typeof x === "string" || x?.url || x?.src);
  if (!first) return null;
  return typeof first === "string" ? first : first?.url ?? first?.src ?? null;
}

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
  buyNow: number | null;
  keysPresent: string | null;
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
  sortable?: boolean;
}[] = [
  { key: "compare", label: "", width: "40px", sortable: false },
  { key: "make", label: "Vehicle", sortable: true },
  { key: "auctionDate", label: "Auction", width: "128px", sortable: true },
  { key: "damage", label: "Damage", width: "148px", sortable: true },
  { key: "odometerMiles", label: "Mileage", num: true, width: "100px", sortable: true },
  { key: "currentBid", label: "Current Bid", num: true, width: "126px", sortable: true },
  { key: "retailValue", label: "Retail", num: true, width: "96px", sortable: true },
  { key: "yardState", label: "State", width: "68px", sortable: true },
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
  const [viewMode, setViewMode] = useState<"table" | "grid">("table");
  const [dense, setDense] = useState(false);
  const [hiddenCols, setHiddenCols] = useState<Record<string, boolean>>({});
  const [focusIdx, setFocusIdx] = useState<number>(-1);
  const [compareMap, setCompareMap] = useState<Record<string, Row>>({});
  const [compareOpen, setCompareOpen] = useState(false);

  const visibleCols = useMemo(
    () => COLS.filter((c) => !hiddenCols[c.key]),
    [hiddenCols]
  );

  function toggleCol(key: string) {
    setHiddenCols((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  // Power-user j/k/Enter keyboard navigation through table rows
  useEffect(() => {
    setFocusIdx(-1);
  }, [rows]);

  useEffect(() => {
    if (viewMode !== "table" || selLot || compareOpen) return;
    function onKey(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "j") {
        e.preventDefault();
        setFocusIdx((i) => Math.min(rows.length - 1, i + 1));
      } else if (e.key === "k") {
        e.preventDefault();
        setFocusIdx((i) => Math.max(0, i - 1));
      } else if (e.key === "Enter" && focusIdx >= 0 && rows[focusIdx]) {
        e.preventDefault();
        setSelLot(rows[focusIdx].lotNumber);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [viewMode, rows, focusIdx, selLot, compareOpen]);

  const compareList = useMemo(() => Object.values(compareMap), [compareMap]);

  function toggleCompare(r: Row) {
    setCompareMap((prev) => {
      const next = { ...prev };
      if (next[r.lotNumber]) {
        delete next[r.lotNumber];
      } else if (Object.keys(next).length < 3) {
        next[r.lotNumber] = r;
      }
      return next;
    });
  }

  const [sel, setSel] = useState<Sel>({});
  const [miles, setMiles] = useState({ min: "", max: "" });
  const [bid, setBid] = useState({ min: "", max: "" });
  const [buyNow, setBuyNow] = useState({ min: "", max: "" });
  const [year, setYear] = useState({ min: "", max: "" });
  const [dates, setDates] = useState({ from: "", to: "" });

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
    {
      id: string;
      name: string;
      filters: Record<string, string | string[]>;
      alertsOn?: boolean;
    }[]
  >([]);
  const [savingName, setSavingName] = useState<string | null>(null);

  // Guards against an older /api/lots response overwriting a newer one.
  const loadSeq = useRef(0);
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
      (bid.min || bid.max ? 1 : 0) +
      (buyNow.min || buyNow.max ? 1 : 0) +
      (year.min || year.max ? 1 : 0) +
      (dates.from || dates.to ? 1 : 0),
    [sel, miles, bid, buyNow, year, dates]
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
    if (buyNow.min) u.set("buyNowMin", buyNow.min);
    if (buyNow.max) u.set("buyNowMax", buyNow.max);
    if (year.min) u.set("yearMin", year.min);
    if (year.max) u.set("yearMax", year.max);
    if (dates.from) u.set("dateFrom", dates.from);
    if (dates.to) u.set("dateTo", dates.to);
    return u;
  }, [sort, dir, debouncedQ, enrichedOnly, sel, miles, bid, buyNow, year, dates]);

  const load = useCallback(async () => {
    setLoading(true);
    setErr(null);
    const u = filterParams();
    u.set("page", String(page));
    u.set("perPage", "50");
    // Responses can arrive out of order: a slow query for an older filter set
    // can land after a fast one for the current set and repaint the table with
    // stale rows. Only the newest request may write to state.
    const seq = ++loadSeq.current;
    try {
      const r = await fetch(`/api/lots?${u}`);
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "Failed to load");
      if (seq !== loadSeq.current) return;
      setRows(d.rows);
      setTotal(d.total);
      setPages(d.pages);
    } catch (e) {
      if (seq !== loadSeq.current) return;
      setErr(e instanceof Error ? e.message : "Failed to load");
    } finally {
      if (seq === loadSeq.current) setLoading(false);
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
        // New searches start silent: the user opts in with the bell, so saving
        // a filter set does not begin sending messages unexpectedly.
        body: JSON.stringify({ name, filters: currentFilters(), alertsOn: false }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "Could not save");
      setSaved((s) => [d.search, ...s]);
      setSavingName(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not save");
    }
  }

  /** Turn delivery for one saved search on or off without re-saving it. */
  async function toggleSearchAlerts(id: string, alertsOn: boolean) {
    // Optimistic: the pill flips immediately, and a failure reverts it so the
    // badge never claims a state the server did not accept.
    setSaved((s) => s.map((x) => (x.id === id ? { ...x, alertsOn } : x)));
    try {
      const r = await fetch("/api/searches", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, alertsOn }),
      });
      if (!r.ok) throw new Error("Could not update alerts");
    } catch (e) {
      setSaved((s) => s.map((x) => (x.id === id ? { ...x, alertsOn: !alertsOn } : x)));
      setErr(e instanceof Error ? e.message : "Could not update alerts");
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
    let nextBuyNow = { min: "", max: "" };
    let nextYear = { min: "", max: "" };
    let nextDates = { from: "", to: "" };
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
      else if (k === "buyNowMin") nextBuyNow = { ...nextBuyNow, min: String(v) };
      else if (k === "buyNowMax") nextBuyNow = { ...nextBuyNow, max: String(v) };
      else if (k === "yearMin") nextYear = { ...nextYear, min: String(v) };
      else if (k === "yearMax") nextYear = { ...nextYear, max: String(v) };
      else if (k === "dateFrom") nextDates = { ...nextDates, from: String(v) };
      else if (k === "dateTo") nextDates = { ...nextDates, to: String(v) };
      // Everything else is a facet with the same allowlist as the API.
      else if (Object.hasOwn(FACET_FIELDS, k)) nextSel[k] = arr(v).map(String);
    }
    setSel(nextSel);
    setMiles(nextMiles);
    setBid(nextBid);
    setBuyNow(nextBuyNow);
    setYear(nextYear);
    setDates(nextDates);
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
    setBuyNow({ min: "", max: "" });
    setYear({ min: "", max: "" });
    setDates({ from: "", to: "" });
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
  if (buyNow.min || buyNow.max) {
    chips.push({
      label: `Buy Now: $${buyNow.min || "0"}–$${buyNow.max || "∞"}`,
      onRemove: () => {
        setBuyNow({ min: "", max: "" });
        setPage(1);
      },
    });
  }
  if (year.min || year.max) {
    chips.push({
      label: `Year: ${year.min || "any"}–${year.max || "any"}`,
      onRemove: () => {
        setYear({ min: "", max: "" });
        setPage(1);
      },
    });
  }
  if (dates.from || dates.to) {
    chips.push({
      label: `Auction: ${dates.from || "any"} → ${dates.to || "any"}`,
      onRemove: () => {
        setDates({ from: "", to: "" });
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
      <PageHeader
        title="Catalog"
        sub={`${fmtInt(total)} indexed vehicle${total === 1 ? "" : "s"} across Copart & IAAI`}
      >
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={`btn sm ${sort === "soon" ? "primary" : ""}`}
            onClick={() => {
              setSort(sort === "soon" ? "scrapedAt" : "soon");
              setDir("asc");
              setPage(1);
            }}
            aria-pressed={sort === "soon"}
            title="Upcoming auctions, soonest first"
          >
            <Clock size={13.5} />
            Ending soon
          </button>

          {savingName === null ? (
            <button
              type="button"
              className="btn sm"
              onClick={() => setSavingName("")}
              disabled={activeCount === 0 && !debouncedQ}
              title={
                activeCount === 0 && !debouncedQ
                  ? "Set a filter or search first"
                  : "Save these filters"
              }
            >
              <IconStar size={13.5} />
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
              <button type="button" className="btn primary sm" onClick={() => void saveSearch()}>
                Save
              </button>
              <button type="button" className="btn ghost sm" onClick={() => setSavingName(null)}>
                Cancel
              </button>
            </span>
          )}

          <a className="btn sm" href={exportHref} download>
            <IconDownload size={13.5} />
            Export CSV
          </a>
        </div>
      </PageHeader>

      <div className="content">
        {/* Unified Vercel Geist Search & Controls Toolbar */}
        <div className="mb-4 flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            className={`btn sm ${facetsOpen ? "" : "primary"}`}
            onClick={() => setFacetsOpen((v) => !v)}
            aria-expanded={facetsOpen}
          >
            <Filter size={13.5} />
            Filters
            {activeCount > 0 && (
              <span className="rounded-full bg-[var(--surface-3)] px-1.5 font-mono text-[10.5px] text-[var(--fg)]">
                {activeCount}
              </span>
            )}
          </button>

          <div className="search min-w-[220px] flex-1 max-w-md">
            <IconSearch size={14} />
            <input
              ref={searchRef}
              placeholder="Search lot #, VIN, make, model…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              aria-label="Search lots"
              title="Search (press /)"
              style={{ paddingRight: q ? 34 : 38 }}
            />
            {q ? (
              <button
                type="button"
                className="btn ghost icon"
                style={{
                  position: "absolute",
                  right: 3,
                  width: 26,
                  minHeight: 26,
                }}
                onClick={() => setQ("")}
                aria-label="Clear search"
              >
                <IconX size={13} />
              </button>
            ) : (
              <span className="pointer-events-none absolute right-2.5 hidden sm:inline">
                <Kbd>/</Kbd>
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 rounded-md border border-[var(--line-strong)] bg-[var(--surface-1)] px-2.5 h-[36px]">
            <GeistSwitch
              checked={enrichedOnly}
              onCheckedChange={(checked) => {
                setEnrichedOnly(checked);
                setPage(1);
              }}
              aria-label="Enriched only"
            />
            <span className="text-[12.5px] text-[var(--fg-muted)] whitespace-nowrap">
              Enriched only
            </span>
          </div>

          <div className="spacer hidden lg:block" />

          <div className="flex items-center gap-2">
            {viewMode === "table" && (
              <GeistPopover
                trigger={
                  <button type="button" className="btn sm">
                    <Columns3 size={13.5} />
                    View
                  </button>
                }
              >
                <div className="space-y-2 p-1">
                  <div className="flex items-center justify-between border-b border-[var(--line)] pb-2">
                    <span className="text-[12px] font-medium text-[var(--fg)]">Compact rows</span>
                    <GeistSwitch checked={dense} onCheckedChange={setDense} aria-label="Compact rows" />
                  </div>
                  <div className="pt-0.5 text-[10.5px] font-medium uppercase tracking-wider text-[var(--fg-faint)]">
                    Columns
                  </div>
                  <div className="space-y-1.5">
                    {COLS.filter((c) => c.key !== "make" && c.key !== "compare").map((c) => (
                      <div key={c.key} className="flex items-center justify-between text-[12.5px]">
                        <span className="text-[var(--fg-muted)]">{c.label}</span>
                        <GeistSwitch
                          checked={!hiddenCols[c.key]}
                          onCheckedChange={() => toggleCol(c.key)}
                          aria-label={`Toggle ${c.label} column`}
                        />
                      </div>
                    ))}
                  </div>
                  <div className="border-t border-[var(--line)] pt-2 font-mono text-[10.5px] text-[var(--fg-faint)]">
                    Keys: j / k / Enter to inspect
                  </div>
                </div>
              </GeistPopover>
            )}

            <div className="inline-flex items-center rounded-md border border-[var(--line-strong)] bg-[var(--bg)] p-0.5">
              <button
                type="button"
                className={`inline-flex items-center gap-1.5 rounded-[5px] px-2.5 py-1 text-[12px] font-medium transition-colors cursor-pointer ${
                  viewMode === "table"
                    ? "bg-[var(--surface-2)] text-[var(--fg)]"
                    : "text-[var(--fg-muted)] hover:text-[var(--fg)]"
                }`}
                onClick={() => setViewMode("table")}
                aria-pressed={viewMode === "table"}
              >
                <Table2 size={13} />
                Table
              </button>
              <button
                type="button"
                className={`inline-flex items-center gap-1.5 rounded-[5px] px-2.5 py-1 text-[12px] font-medium transition-colors cursor-pointer ${
                  viewMode === "grid"
                    ? "bg-[var(--surface-2)] text-[var(--fg)]"
                    : "text-[var(--fg-muted)] hover:text-[var(--fg)]"
                }`}
                onClick={() => setViewMode("grid")}
                aria-pressed={viewMode === "grid"}
              >
                <LayoutGrid size={13} />
                Grid
              </button>
            </div>
          </div>
        </div>

        {saved.length > 0 && (
          <div className="mb-3 flex flex-wrap items-center gap-1.5" aria-label="Saved searches">
            <span className="mr-1 font-mono text-[11px] uppercase tracking-wider text-[var(--fg-faint)]">
              Saved
            </span>
            {saved.map((sv) => (
              <span key={sv.id} className="pill">
                <button
                  type="button"
                  className="pillmain"
                  onClick={() => applySearch(sv.filters)}
                  title="Apply these filters"
                >
                  {sv.name}
                </button>
                <button
                  type="button"
                  className={`pillx${sv.alertsOn ? " on" : ""}`}
                  onClick={() => void toggleSearchAlerts(sv.id, !sv.alertsOn)}
                  aria-pressed={Boolean(sv.alertsOn)}
                  aria-label={`${sv.alertsOn ? "Disable" : "Enable"} alerts for ${sv.name}`}
                  title={sv.alertsOn ? "Alerts on" : "Alerts off"}
                >
                  <IconBell size={11} />
                </button>
                <button
                  type="button"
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

        {chips.length > 0 && (
          <div className="chips">
            {chips.map((c, i) => (
              <span className="chip" key={i}>
                <span title={c.label}>{c.label}</span>
                <button type="button" onClick={c.onRemove} aria-label={`Remove ${c.label}`}>
                  <IconX size={11} />
                </button>
              </span>
            ))}
            <button type="button" className="linkbtn" onClick={clearAll}>
              Clear all
            </button>
          </div>
        )}

        <div
          className="catalog"
          style={facetsOpen ? undefined : { gridTemplateColumns: "minmax(0, 1fr)" }}
        >
          {facetsOpen && (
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
                <button type="button" className="linkbtn" onClick={clearAll}>
                  Clear
                </button>
              )}
              <button
                type="button"
                className="linkbtn"
                onClick={() => setFacetsOpen(false)}
                aria-label="Hide filters"
              >
                <IconX size={13} />
              </button>
            </div>

            <div className="facets-body" id="facets-body" data-open="true">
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

              <section>
                <div className="facet-title">
                  Buy Now
                  {(buyNow.min || buyNow.max) && (
                    <span className="facet-badge">1</span>
                  )}
                </div>
                <div className="range">
                  <input
                    inputMode="numeric"
                    placeholder="min $"
                    aria-label="Minimum Buy Now price"
                    value={buyNow.min}
                    onChange={(e) => {
                      setBuyNow((b) => ({ ...b, min: e.target.value }));
                      setPage(1);
                    }}
                  />
                  <span>–</span>
                  <input
                    inputMode="numeric"
                    placeholder="max $"
                    aria-label="Maximum Buy Now price"
                    value={buyNow.max}
                    onChange={(e) => {
                      setBuyNow((b) => ({ ...b, max: e.target.value }));
                      setPage(1);
                    }}
                  />
                </div>
              </section>

              <section>
                <div className="facet-title">
                  Year
                  {(year.min || year.max) && <span className="facet-badge">1</span>}
                </div>
                <div className="range">
                  <input
                    inputMode="numeric"
                    placeholder="from"
                    aria-label="Earliest year"
                    value={year.min}
                    onChange={(e) => {
                      setYear((y) => ({ ...y, min: e.target.value }));
                      setPage(1);
                    }}
                  />
                  <span>–</span>
                  <input
                    inputMode="numeric"
                    placeholder="to"
                    aria-label="Latest year"
                    value={year.max}
                    onChange={(e) => {
                      setYear((y) => ({ ...y, max: e.target.value }));
                      setPage(1);
                    }}
                  />
                </div>
              </section>

              <section>
                <div className="facet-title">
                  Auction date
                  {(dates.from || dates.to) && (
                    <span className="facet-badge">1</span>
                  )}
                </div>
                <div className="range">
                  <input
                    type="date"
                    aria-label="Auctions from"
                    value={dates.from}
                    onChange={(e) => {
                      setDates((d) => ({ ...d, from: e.target.value }));
                      setPage(1);
                    }}
                  />
                  <span>–</span>
                  <input
                    type="date"
                    aria-label="Auctions until"
                    value={dates.to}
                    onChange={(e) => {
                      setDates((d) => ({ ...d, to: e.target.value }));
                      setPage(1);
                    }}
                  />
                </div>
                <form
                  className="range"
                  style={{ marginTop: 6 }}
                  onSubmit={(e) => {
                    e.preventDefault();
                  }}
                >
                  <button
                    type="button"
                    className="facet"
                    onClick={() => {
                      // A week ahead is the window a buyer actually plans in.
                      const from = new Date();
                      const to = new Date(from.getTime() + 7 * 86_400_000);
                      setDates({
                        from: from.toISOString().slice(0, 10),
                        to: to.toISOString().slice(0, 10),
                      });
                      setPage(1);
                    }}
                  >
                    <span className="box">
                      <IconCheck />
                    </span>
                    <span className="label">Next 7 days</span>
                  </button>
                </form>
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
          )}

          <main style={{ minWidth: 0 }}>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
              <span className="text-[var(--fg-muted)]">
                {loading ? (
                  "Updating results…"
                ) : (
                  <>
                    Showing <strong className="num text-[var(--fg)]">{fmtInt(start)}–{fmtInt(end)}</strong> of{" "}
                    <strong className="num text-[var(--fg)]">{fmtInt(total)}</strong>{" "}
                    {total === 1 ? "lot" : "lots"}
                  </>
                )}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  className="btn sm"
                  disabled={page <= 1 || loading}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  Prev
                </button>
                <span className="px-1.5 font-mono text-[11.5px] text-[var(--fg-faint)]">
                  {page} / {pages}
                </span>
                <button
                  type="button"
                  className="btn sm"
                  disabled={page >= pages || loading}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Next
                </button>
              </div>
            </div>

            {err && (
              <div style={{ marginBottom: 12 }}>
                <Alert tone="err">{err}</Alert>
              </div>
            )}

            {viewMode === "grid" ? (
              rows.length === 0 && !loading && !err ? (
                <div className="card">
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
                </div>
              ) : (
                <div className="lot-grid">
                  {rows.map((r) => {
                    const imgUrl = firstImageUrl(r.images);
                    const cd = auctionCountdown(r.auctionDate);
                    const title = [r.year, r.make, r.model, r.trim].filter(Boolean).join(" ") || `Lot #${r.lotNumber}`;
                    const compared = Boolean(compareMap[r.lotNumber]);
                    return (
                      <article key={r.lotNumber} className="lot-card">
                        <div className="lot-card-media" onClick={() => openLot(r.lotNumber)}>
                          {imgUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={imgUrl} alt={title} loading="lazy" />
                          ) : (
                            <div className="grid h-full place-items-center text-[12px] text-[var(--fg-faint)]">
                              No photo
                            </div>
                          )}
                          <div className="lot-card-badges">
                            {cd && (
                              <span className="rounded-full bg-black/80 px-2.5 py-0.5 font-mono text-[11px] font-medium text-white backdrop-blur-sm">
                                {cd.label}
                              </span>
                            )}
                            {Number(r.buyNow) > 0 && (
                              <span className="rounded-full bg-emerald-500/90 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-black">
                                Buy Now {money(r.buyNow)}
                              </span>
                            )}
                            {r.lotNumber.startsWith("iaai-") && (
                              <span className="rounded-full bg-amber-400/90 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-black">
                                IAAI
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="lot-card-body">
                          <div className="lot-card-title" onClick={() => openLot(r.lotNumber)}>
                            {title}
                          </div>
                          <div className="muted text-[12px]">
                            <span className="mono">#{r.lotNumber}</span> · {orDash(r.damage)} · {orDash(r.yardState)}
                            {r.odometerMiles !== null ? ` · ${fmtInt(r.odometerMiles)} mi` : ""}
                          </div>
                          <div className="lot-card-prices">
                            <div>
                              <div className="text-[10.5px] text-[var(--fg-faint)]">Current bid</div>
                              <div className="num text-[13.5px] font-semibold">{money(r.currentBid)}</div>
                            </div>
                            <div>
                              <div className="text-[10.5px] text-[var(--fg-faint)]">Retail ACV</div>
                              <div className="num muted text-[13.5px] font-medium">{money(r.retailValue)}</div>
                            </div>
                          </div>
                          <div className="lot-card-foot">
                            <button
                              type="button"
                              className="btn primary sm flex-1"
                              onClick={() => openLot(r.lotNumber)}
                            >
                              Inspect &amp; AI
                            </button>
                            <button
                              type="button"
                              className={`btn sm ${compared ? "primary" : ""}`}
                              onClick={() => toggleCompare(r)}
                              disabled={!compared && compareList.length >= 3}
                              title="Compare up to 3 lots side-by-side"
                            >
                              {compared ? "✓ Added" : "Compare"}
                            </button>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )
            ) : (
            <div className="tablecard">
              <div className="tablescroll">
                <table className={dense ? "text-[12px]" : undefined}>
                  <thead>
                    <tr>
                      {visibleCols.map((c) => (
                        <th
                          key={c.key}
                          className={c.sortable ? "sortable" : undefined}
                          onClick={c.sortable ? () => clickSort(c.key) : undefined}
                          aria-sort={
                            !c.sortable
                              ? undefined
                              : sort === c.key
                                ? dir === "asc"
                                  ? "ascending"
                                  : "descending"
                                : "none"
                          }
                          style={{ width: c.width, textAlign: c.num ? "right" : undefined }}
                          title={c.sortable ? `Sort by ${c.label}` : undefined}
                        >
                          <span>{c.label}</span>
                          {c.sortable && (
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
                          )}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {loading && !rows.length && (
                      <SkeletonRows rows={10} cols={visibleCols.length} />
                    )}
                    {rows.map((r, rowIdx) => {
                      const title = [r.year, r.make, r.model, r.trim].filter(Boolean).join(" ") || `Lot #${r.lotNumber}`;
                      const cd = auctionCountdown(r.auctionDate);
                      const compared = Boolean(compareMap[r.lotNumber]);
                      const pad = dense ? { paddingBlock: 6 } : undefined;
                      return (
                        <tr
                          key={r.lotNumber}
                          className={`clickable${focusIdx === rowIdx ? " bg-[var(--surface-2)]" : ""}`}
                          tabIndex={0}
                          onMouseEnter={() => setFocusIdx(rowIdx)}
                          onClick={() => openLot(r.lotNumber)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              openLot(r.lotNumber);
                            }
                          }}
                        >
                          <td
                            style={{ width: 40, ...(pad ?? {}) }}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              onClick={() => toggleCompare(r)}
                              disabled={!compared && compareList.length >= 3}
                              aria-pressed={compared}
                              aria-label={compared ? `Remove ${r.lotNumber} from compare` : `Compare ${r.lotNumber}`}
                              title={compared ? "Selected for compare" : "Add to side-by-side compare"}
                              className={`flex h-4 w-4 items-center justify-center rounded-[4px] border transition-colors cursor-pointer disabled:opacity-35 ${
                                compared
                                  ? "border-[var(--fg)] bg-[var(--fg)] text-[var(--bg)]"
                                  : "border-[var(--line-strong)] bg-transparent hover:border-[var(--fg-muted)]"
                              }`}
                            >
                              {compared && <IconCheck size={11} />}
                            </button>
                          </td>

                          <td style={{ whiteSpace: "normal", minWidth: 240, ...(pad ?? {}) }}>
                            <div className="flex items-center gap-3">
                              <Thumb images={r.images} alt={title} />
                              <div className="min-w-0">
                                <div className="truncate font-medium text-[var(--fg)]">
                                  {title}
                                </div>
                                <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[11px] text-[var(--fg-faint)]">
                                  <span>#{r.lotNumber}</span>
                                  {r.lotNumber.startsWith("iaai-") && (
                                    <span className="rounded bg-[var(--warn-weak)] px-1 text-[10px] text-[var(--warn)]">
                                      IAAI
                                    </span>
                                  )}
                                  {r.detailEnriched === 1 && (
                                    <span className="rounded bg-[var(--surface-2)] px-1 text-[10px] text-[var(--fg-muted)]">
                                      enriched
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>
                          </td>

                          {!hiddenCols.auctionDate && (
                            <td style={pad}>
                              <div className="flex flex-col items-start gap-0.5">
                                <span className={r.auctionDate ? "mono text-[12px]" : "cell-empty"}>
                                  {r.auctionDate ? day(r.auctionDate) : "—"}
                                </span>
                                {cd && (
                                  <span className={`badge ${cd.tone}`} style={{ fontSize: 10, padding: "0 6px" }}>
                                    {cd.label}
                                  </span>
                                )}
                              </div>
                            </td>
                          )}

                          {!hiddenCols.damage && (
                            <td
                              className={r.damage ? "muted" : "cell-empty"}
                              style={{ maxWidth: 160, overflow: "hidden", textOverflow: "ellipsis", ...(pad ?? {}) }}
                              title={r.damage ?? undefined}
                            >
                              {orDash(r.damage)}
                            </td>
                          )}

                          {!hiddenCols.odometerMiles && (
                            <td
                              className={r.odometerMiles === null ? "cell-empty" : "num mono muted"}
                              style={{ textAlign: "right", ...(pad ?? {}) }}
                              title={r.odometer ?? undefined}
                            >
                              {r.odometerMiles !== null
                                ? fmtInt(r.odometerMiles)
                                : (r.odometer ?? "—")}
                            </td>
                          )}

                          {!hiddenCols.currentBid && (
                            <td style={{ textAlign: "right", ...(pad ?? {}) }} className="num mono">
                              {r.currentBid === null ? (
                                <span className="cell-empty">—</span>
                              ) : (
                                <span className="font-semibold text-[var(--fg)]">{money(r.currentBid)}</span>
                              )}
                              {Number(r.buyNow) > 0 && (
                                <span
                                  className="buynow-badge"
                                  title={`Buy Now ${money(r.buyNow)}`}
                                >
                                  BN
                                </span>
                              )}
                            </td>
                          )}

                          {!hiddenCols.retailValue && (
                            <td style={{ textAlign: "right", ...(pad ?? {}) }} className="num mono muted">
                              {money(r.retailValue)}
                            </td>
                          )}

                          {!hiddenCols.yardState && (
                            <td className={r.yardState ? "mono" : "cell-empty"} style={pad}>
                              {r.yardState ? (
                                <span className="badge neutral plain">{r.yardState}</span>
                              ) : (
                                "—"
                              )}
                            </td>
                          )}
                        </tr>
                      );
                    })}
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
            )}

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

      {compareList.length > 0 && (
        <div className="compare-tray" role="region" aria-label="Lot comparison">
          <span style={{ fontSize: 12.5 }}>
            <strong>{compareList.length}</strong>/3 lots selected
          </span>
          <button
            type="button"
            className="btn primary sm"
            disabled={compareList.length < 2}
            onClick={() => setCompareOpen(true)}
          >
            Compare side-by-side
          </button>
          <button
            type="button"
            className="btn ghost sm"
            onClick={() => setCompareMap({})}
          >
            Clear
          </button>
        </div>
      )}

      {compareOpen && compareList.length >= 2 && (
        <Drawer
          title={`Comparing ${compareList.length} lots`}
          sub="Side-by-side bid, retail, mileage, damage, and state"
          onClose={() => setCompareOpen(false)}
        >
          <div className="compare-grid" style={{ marginTop: 14 }}>
            {compareList.map((r) => {
              const imgUrl = firstImageUrl(r.images);
              return (
                <div key={r.lotNumber} className="card" style={{ padding: 12 }}>
                  {imgUrl && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={imgUrl}
                      alt={r.lotNumber}
                      style={{ width: "100%", aspectRatio: "16/10", objectFit: "cover", borderRadius: 6, marginBottom: 8 }}
                    />
                  )}
                  <strong style={{ display: "block", marginBottom: 4 }}>
                    {[r.year, r.make, r.model].filter(Boolean).join(" ")}
                  </strong>
                  <div className="mono muted" style={{ fontSize: 11.5, marginBottom: 8 }}>
                    #{r.lotNumber}
                  </div>
                  <dl className="kv">
                    <dt>Bid</dt><dd className="num">{money(r.currentBid)}</dd>
                    <dt>Retail</dt><dd className="num">{money(r.retailValue)}</dd>
                    <dt>Buy Now</dt><dd className="num">{money(r.buyNow)}</dd>
                    <dt>Miles</dt><dd className="num">{r.odometerMiles !== null ? fmtInt(r.odometerMiles) : orDash(r.odometer)}</dd>
                    <dt>Damage</dt><dd>{orDash(r.damage)}</dd>
                    <dt>State</dt><dd>{orDash(r.yardState)}</dd>
                    <dt>Auction</dt><dd>{orDash(r.auctionDate)}</dd>
                  </dl>
                  <button
                    type="button"
                    className="btn primary sm"
                    style={{ width: "100%", marginTop: 10 }}
                    onClick={() => {
                      setCompareOpen(false);
                      openLot(r.lotNumber);
                    }}
                  >
                    Open full inspector
                  </button>
                </div>
              );
            })}
          </div>
        </Drawer>
      )}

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
  const [tab, setTab] = useState<InspectorTab>("overview");
  const [archivedOverride, setArchivedOverride] = useState<string[] | null>(null);

  useEffect(() => {
    setTab("overview");
    setArchivedOverride(null);
  }, [lotNumber]);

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
        toast.success(`Removed #${lotNumber} from Watchlist`);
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
        toast.success(`Added #${lotNumber} to Watchlist`);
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

  const archivedImgs = useMemo<string[]>(() => {
    if (archivedOverride) return archivedOverride;
    const raw = data?.lot?.extra?.archived_images;
    return Array.isArray(raw) ? raw.filter((u: unknown): u is string => typeof u === "string") : [];
  }, [data, archivedOverride]);

  const imgs = useMemo<string[]>(() => {
    if (archivedImgs.length > 0) return archivedImgs.slice(0, 60);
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
  }, [data, archivedImgs]);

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
          <div className="drawer-actions" style={{ flexWrap: "wrap" }}>
            <button
              type="button"
              className={watched ? "btn sm" : "btn ghost sm"}
              onClick={() => void toggleWatch()}
              disabled={watchBusy}
            >
              <IconStar size={14} />
              {watched ? "Watching" : "Watch lot"}
            </button>
            <LotQuickActions
              lotNumber={lotNumber}
              archivedCount={archivedImgs.length}
              onArchived={(urls) => setArchivedOverride(urls)}
            />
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
            <GeistCopyButton
              value={
                typeof window !== "undefined"
                  ? `${window.location.origin}/lots?lot=${encodeURIComponent(lotNumber)}`
                  : `/lots?lot=${encodeURIComponent(lotNumber)}`
              }
              label="Lot link copied"
              className="ghost"
            >
              Copy link
            </GeistCopyButton>
          </div>

          <div className="drawer-tabs" role="tablist" aria-label="Lot inspector views">
            {(
              [
                ["overview", "Overview"],
                ["ai", "AI Vision"],
                ["fees", "Fee Calc"],
                ["comps", "Comps"],
                ["vin", "VIN & Recalls"],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={tab === k}
                className={`drawer-tab${tab === k ? " active" : ""}`}
                onClick={() => setTab(k)}
              >
                {label}
              </button>
            ))}
          </div>

          {tab === "ai" && (
            <AiAnalysisPanel lotNumber={lotNumber} defaultBid={L.currentBid ?? 0} />
          )}
          {tab === "fees" && (
            <FeeCalculatorPanel lotNumber={lotNumber} initialBid={L.currentBid ?? 0} />
          )}
          {tab === "comps" && (
            <MarketCompsPanel make={L.make} model={L.model} year={L.year} />
          )}
          {tab === "vin" && <VinDecodePanel vin={L.vin} />}

          {tab === "overview" && (
            <>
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
            {archivedImgs.length > 0 && (
              <span className="badge good" style={{ marginLeft: 8 }}>R2 CDN</span>
            )}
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
