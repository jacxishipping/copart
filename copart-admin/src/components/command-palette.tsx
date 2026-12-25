"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { IconSearch, IconX } from "@/components/icons";
import { money } from "@/lib/format";

type QuickPage = {
  href: string;
  label: string;
  hint: string;
};

const QUICK_PAGES: QuickPage[] = [
  { href: "/dashboard", label: "Overview", hint: "Catalog & live system health" },
  { href: "/lots", label: "Catalog", hint: "Search 97k+ vehicles (grid & table)" },
  { href: "/deals", label: "Deals Finder", hint: "Top undervalued lots ranked by score" },
  { href: "/watchlist", label: "Watchlist", hint: "Tracked lots & target bids" },
  { href: "/alerts", label: "Alerts", hint: "Saved search notifications" },
  { href: "/jobs", label: "Jobs", hint: "Crawler, sharded BullMQ, sniper & live SSE logs" },
  { href: "/api-keys", label: "API Keys", hint: "Keys, scopes, rate limits & usage" },
  { href: "/docs", label: "API Docs", hint: "Interactive OpenAPI 3.1 playground" },
  { href: "/api/graphql", label: "GraphQL", hint: "Interactive GraphiQL explorer" },
  { href: "/settings", label: "Settings", hint: "Proxies, throttling, skip-existing & schedules" },
];

type SuggestResponse = {
  data?: {
    suggestions?: {
      makes?: Array<{ value: string; count: number }>;
      models?: Array<{ value: string; count: number }>;
      states?: Array<{ value: string; count: number }>;
    };
    lots?: Array<{
      lotNumber: string;
      label: string;
      damage: string | null;
      yardState: string | null;
      currentBid: number | null;
      retailValue: number | null;
      vin: string | null;
    }>;
  };
  meta?: {
    engine?: string;
    processingTimeMs?: number;
    estimatedTotalHits?: number;
  };
};

type ActionItem = {
  id: string;
  group: "Lots" | "Makes" | "Pages";
  title: string;
  sub?: string;
  right?: string;
  href: string;
};

export function CommandPalette() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [suggest, setSuggest] = useState<SuggestResponse | null>(null);
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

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
    setActiveIdx(0);
    setTimeout(() => inputRef.current?.focus(), 10);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setSuggest(null);
      setLoading(false);
      return;
    }
    let alive = true;
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const r = await fetch(
          `/api/v1/search/suggest?q=${encodeURIComponent(trimmed)}&limit=7`,
          { cache: "no-store" }
        );
        if (!r.ok) return;
        const j = (await r.json()) as SuggestResponse;
        if (alive) {
          setSuggest(j);
          setActiveIdx(0);
        }
      } catch {
        /* ignore transient cancel */
      } finally {
        if (alive) setLoading(false);
      }
    }, 130);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [open, query]);

  const items = useMemo<ActionItem[]>(() => {
    const out: ActionItem[] = [];
    const qLower = query.trim().toLowerCase();

    for (const lot of suggest?.data?.lots ?? []) {
      out.push({
        id: `lot:${lot.lotNumber}`,
        group: "Lots",
        title: lot.label || `Lot ${lot.lotNumber}`,
        sub: `#${lot.lotNumber}${lot.damage ? ` · ${lot.damage}` : ""}${lot.yardState ? ` · ${lot.yardState}` : ""}`,
        right: lot.currentBid ? money(lot.currentBid) : undefined,
        href: `/lots?lot=${encodeURIComponent(lot.lotNumber)}`,
      });
    }

    if (qLower) {
      for (const mk of (suggest?.data?.suggestions?.makes ?? []).slice(0, 4)) {
        out.push({
          id: `make:${mk.value}`,
          group: "Makes",
          title: mk.value,
          sub: `${mk.count.toLocaleString()} matching lots`,
          href: `/lots?make=${encodeURIComponent(mk.value)}`,
        });
      }
    }

    const matchingPages = QUICK_PAGES.filter(
      (p) =>
        !qLower ||
        p.label.toLowerCase().includes(qLower) ||
        p.hint.toLowerCase().includes(qLower)
    );
    for (const p of matchingPages.slice(0, qLower ? 4 : 8)) {
      out.push({
        id: `page:${p.href}`,
        group: "Pages",
        title: p.label,
        sub: p.hint,
        href: p.href,
      });
    }

    return out;
  }, [query, suggest]);

  const selectItem = useCallback(
    (item: ActionItem) => {
      setOpen(false);
      setQuery("");
      if (item.href.startsWith("/api/")) {
        window.open(item.href, "_blank", "noopener,noreferrer");
      } else {
        router.push(item.href);
      }
    },
    [router]
  );

  if (!open) return null;

  return (
    <div
      className="cmdk-backdrop"
      role="presentation"
      onClick={() => setOpen(false)}
    >
      <div
        className="cmdk-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Quick search"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="cmdk-input-row">
          <IconSearch size={16} />
          <input
            ref={inputRef}
            className="cmdk-input"
            placeholder="Search lots, VIN, make/model (typo-tolerant), or jump to a page…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActiveIdx((i) => Math.min(Math.max(0, items.length - 1), i + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIdx((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter" && items[activeIdx]) {
                e.preventDefault();
                selectItem(items[activeIdx]);
              }
            }}
          />
          {loading && <span className="faint" style={{ fontSize: 11 }}>Searching…</span>}
          <button
            type="button"
            className="btn ghost sm"
            onClick={() => setOpen(false)}
            aria-label="Close search"
          >
            <IconX size={14} />
          </button>
        </div>

        <div className="cmdk-list">
          {items.length === 0 ? (
            <div className="cmdk-empty">
              No matches for &ldquo;{query}&rdquo;. Try a make, model, VIN, or lot number.
            </div>
          ) : (
            items.map((item, idx) => {
              const showGroup = idx === 0 || items[idx - 1].group !== item.group;
              return (
                <div key={item.id}>
                  {showGroup && <div className="cmdk-group">{item.group}</div>}
                  <button
                    type="button"
                    className={`cmdk-item${idx === activeIdx ? " active" : ""}`}
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => selectItem(item)}
                  >
                    <div style={{ minWidth: 0, textAlign: "left" }}>
                      <div className="cmdk-item-title">{item.title}</div>
                      {item.sub && <div className="cmdk-item-sub">{item.sub}</div>}
                    </div>
                    {item.right && <span className="cmdk-item-right num">{item.right}</span>}
                  </button>
                </div>
              );
            })
          )}
        </div>

        <div className="cmdk-foot">
          <span>↑↓ navigate · ↵ open · Esc close</span>
          {suggest?.meta?.engine && (
            <span className="mono">
              {suggest.meta.engine}
              {typeof suggest.meta.processingTimeMs === "number"
                ? ` · ${suggest.meta.processingTimeMs}ms`
                : ""}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
