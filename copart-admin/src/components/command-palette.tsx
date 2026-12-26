"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Car, Search, Sparkles } from "lucide-react";
import { IconX } from "@/components/icons";
import { Kbd } from "@/components/geist/primitives";
import { money } from "@/lib/format";

type SuggestLot = {
  lotNumber: string;
  year: string | null;
  make: string | null;
  model: string | null;
  yardState: string | null;
  currentBid: number | null;
  damage: string | null;
  source?: string | null;
};

type SuggestResponse = {
  data?: {
    engine?: string;
    lots?: SuggestLot[];
    makes?: string[];
  };
};

const QUICK_PAGES = [
  { label: "Overview", sub: "Live health, Recharts analytics & SSE feed", href: "/dashboard" },
  { label: "Deals Finder", sub: "AI-scored undervalued vehicles & equity", href: "/deals" },
  { label: "Catalog", sub: "Browse, filter, grid view & compare lots", href: "/lots" },
  { label: "Watchlist", sub: "Tracked lots & price targets", href: "/watchlist" },
  { label: "Alerts & Saved Searches", sub: "Alert triggers & webhook rules", href: "/alerts" },
  { label: "Scraper Jobs", sub: "Deployments, shards & live log stream", href: "/jobs" },
  { label: "API Keys", sub: "Generate keys & monitor quotas", href: "/api-keys" },
  { label: "Settings", sub: "Workers, proxies, Browserless & cron", href: "/settings" },
  { label: "API Docs", sub: "OpenAPI 3.1 interactive reference", href: "/docs" },
  { label: "GraphQL Playground", sub: "Explore /api/graphql schema", href: "/api/graphql" },
];

export function CommandPalette() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [lots, setLots] = useState<SuggestLot[]>([]);
  const [makes, setMakes] = useState<string[]>([]);
  const [engine, setEngine] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const close = useCallback(() => {
    setOpen(false);
    setQuery("");
    setLots([]);
    setMakes([]);
    setSelected(0);
  }, []);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((v) => !v);
      } else if (e.key === "Escape") {
        setOpen(false);
      }
    }
    function onCustomOpen() {
      setOpen(true);
    }
    window.addEventListener("keydown", onKey);
    window.addEventListener("copart:open-cmdk", onCustomOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("copart:open-cmdk", onCustomOpen);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => inputRef.current?.focus(), 20);
    return () => clearTimeout(t);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const q = query.trim();
    if (q.length < 2) {
      setLots([]);
      setMakes([]);
      setEngine("");
      setLoading(false);
      return;
    }
    const ctrl = new AbortController();
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/v1/search/suggest?q=${encodeURIComponent(q)}&limit=8`,
          { signal: ctrl.signal }
        );
        if (!res.ok) return;
        const json = (await res.json()) as SuggestResponse;
        setLots(json.data?.lots ?? []);
        setMakes(json.data?.makes ?? []);
        setEngine(json.data?.engine ?? "");
        setSelected(0);
      } catch {
        // aborted
      } finally {
        setLoading(false);
      }
    }, 120);

    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [open, query]);

  const filteredPages = query.trim()
    ? QUICK_PAGES.filter((p) =>
        `${p.label} ${p.sub}`.toLowerCase().includes(query.trim().toLowerCase())
      )
    : QUICK_PAGES;

  type Item =
    | { kind: "lot"; lot: SuggestLot }
    | { kind: "make"; make: string }
    | { kind: "page"; label: string; sub: string; href: string };

  const items: Item[] = [
    ...lots.map((lot): Item => ({ kind: "lot", lot })),
    ...makes.slice(0, 4).map((make): Item => ({ kind: "make", make })),
    ...filteredPages.map((p): Item => ({ kind: "page", ...p })),
  ];

  function activate(item: Item) {
    close();
    if (item.kind === "lot") {
      router.push(`/lots?q=${encodeURIComponent(item.lot.lotNumber)}`);
    } else if (item.kind === "make") {
      router.push(`/lots?make=${encodeURIComponent(item.make)}`);
    } else {
      router.push(item.href);
    }
  }

  function onInputKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelected((i) => Math.min(Math.max(items.length - 1, 0), i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelected((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter" && items[selected]) {
      e.preventDefault();
      activate(items[selected]);
    }
  }

  if (!open) return null;

  let idx = -1;

  return (
    <div className="cmdk-backdrop" onClick={close}>
      <div
        className="cmdk-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="cmdk-input-row">
          <Search size={16} strokeWidth={1.7} />
          <input
            ref={inputRef}
            className="cmdk-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onInputKeyDown}
            placeholder="Search lot #, VIN, make, model, or jump to a page…"
            aria-label="Search catalog and pages"
          />
          {query && (
            <button
              type="button"
              className="btn ghost icon"
              onClick={() => setQuery("")}
              aria-label="Clear search"
            >
              <IconX size={14} />
            </button>
          )}
          <Kbd>ESC</Kbd>
        </div>

        <div className="cmdk-list">
          {loading && query.trim().length >= 2 && lots.length === 0 && (
            <div className="cmdk-empty">Searching Meilisearch index…</div>
          )}

          {lots.length > 0 && (
            <>
              <div className="cmdk-group">
                Vehicles {engine ? `· ${engine}` : ""}
              </div>
              {lots.map((lot) => {
                idx++;
                const active = idx === selected;
                const currentIdx = idx;
                return (
                  <button
                    key={lot.lotNumber}
                    type="button"
                    className={`cmdk-item${active ? " active" : ""}`}
                    onMouseEnter={() => setSelected(currentIdx)}
                    onClick={() => activate({ kind: "lot", lot })}
                  >
                    <div className="flex min-w-0 items-center gap-2.5 text-left">
                      <Car size={14} className="shrink-0 text-[var(--fg-faint)]" />
                      <div className="min-w-0">
                        <div className="cmdk-item-title">
                          {[lot.year, lot.make, lot.model].filter(Boolean).join(" ") ||
                            `Lot #${lot.lotNumber}`}
                        </div>
                        <div className="cmdk-item-sub">
                          <span className="mono">#{lot.lotNumber}</span>
                          {lot.yardState ? ` · ${lot.yardState}` : ""}
                          {lot.damage ? ` · ${lot.damage}` : ""}
                        </div>
                      </div>
                    </div>
                    <div className="cmdk-item-right num">
                      {lot.currentBid != null ? money(lot.currentBid) : "—"}
                    </div>
                  </button>
                );
              })}
            </>
          )}

          {makes.length > 0 && (
            <>
              <div className="cmdk-group">Filter by Make</div>
              {makes.slice(0, 4).map((make) => {
                idx++;
                const active = idx === selected;
                const currentIdx = idx;
                return (
                  <button
                    key={make}
                    type="button"
                    className={`cmdk-item${active ? " active" : ""}`}
                    onMouseEnter={() => setSelected(currentIdx)}
                    onClick={() => activate({ kind: "make", make })}
                  >
                    <div className="flex items-center gap-2">
                      <Sparkles size={13.5} className="text-[var(--fg-faint)]" />
                      <div className="cmdk-item-title">{make}</div>
                    </div>
                    <span className="text-[12px] text-[var(--fg-faint)]">Filter catalog →</span>
                  </button>
                );
              })}
            </>
          )}

          {filteredPages.length > 0 && (
            <>
              <div className="cmdk-group">Navigation</div>
              {filteredPages.map((p) => {
                idx++;
                const active = idx === selected;
                const currentIdx = idx;
                return (
                  <button
                    key={p.href}
                    type="button"
                    className={`cmdk-item${active ? " active" : ""}`}
                    onMouseEnter={() => setSelected(currentIdx)}
                    onClick={() => activate({ kind: "page", ...p })}
                  >
                    <div className="min-w-0 text-left">
                      <div className="cmdk-item-title">{p.label}</div>
                      <div className="cmdk-item-sub">{p.sub}</div>
                    </div>
                    <ArrowRight size={13.5} className="shrink-0 text-[var(--fg-faint)]" />
                  </button>
                );
              })}
            </>
          )}

          {!loading && items.length === 0 && (
            <div className="cmdk-empty">No results for “{query}”.</div>
          )}
        </div>

        <div className="cmdk-foot">
          <span className="flex items-center gap-1.5">
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd> navigate
            <Kbd className="ml-1.5">↵</Kbd> open
          </span>
          <span className="mono">Meilisearch Instant</span>
        </div>
      </div>
    </div>
  );
}
