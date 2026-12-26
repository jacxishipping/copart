"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Radio } from "lucide-react";
import { StatusDot } from "@/components/geist/primitives";
import { fmtInt } from "@/lib/format";

type HealthPayload = {
  db?: string;
  worker?: { online?: boolean; status?: string; currentJobName?: string | null };
  redis?: { configured?: boolean; ok?: boolean; latencyMs?: number };
  searchEngine?: {
    engine?: string;
    configured?: boolean;
    ok?: boolean;
    index?: string;
    documents?: number;
    latencyMs?: number;
  };
  storage?: { r2Configured?: boolean };
};

type LiveEvent = {
  id: string;
  type: string;
  summary: string;
  ts: string;
  lotNumber?: string;
};

function summarizeEvent(type: string, payload: Record<string, unknown>): { summary: string; lotNumber?: string } {
  const ln = typeof payload.lotNumber === "string" ? payload.lotNumber : undefined;
  switch (type) {
    case "ready":
      return { summary: `Connected (${payload.mode ?? "live"} stream)` };
    case "job.queued":
      return { summary: `Queued ${payload.jobName ?? "job"} (${payload.trigger ?? "manual"})` };
    case "job.started":
      return { summary: `Started ${payload.jobName ?? "job"}` };
    case "job.finished":
      return { summary: `Finished ${payload.jobName ?? "job"} → ${payload.status ?? "done"}` };
    case "catalog.synced":
      return { summary: `Synced catalog (${payload.jobName ?? "crawl"}) to Postgres & Meilisearch` };
    case "bid.updated":
      return {
        summary: `Lot #${ln} (${payload.year ?? ""} ${payload.make ?? ""} ${payload.model ?? ""}): $${payload.previousBid ?? 0} → $${payload.currentBid ?? 0}`,
        lotNumber: ln,
      };
    case "lot.sold":
      return {
        summary: `SOLD Lot #${ln} (${payload.year ?? ""} ${payload.make ?? ""} ${payload.model ?? ""}) at $${payload.soldPrice ?? 0}`,
        lotNumber: ln,
      };
    default:
      return { summary: type };
  }
}

export function HealthStrip() {
  const [health, setHealth] = useState<HealthPayload | null>(null);

  useEffect(() => {
    let alive = true;
    const loadHealth = async () => {
      try {
        const r = await fetch("/api/v1/health", { cache: "no-store" });
        if (!r.ok) return;
        const j = await r.json();
        if (alive && j?.data) setHealth(j.data);
      } catch {
        /* ignore transient */
      }
    };
    void loadHealth();
    const t = setInterval(() => void loadHealth(), 20_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  return (
    <div className="health-strip" aria-label="Infrastructure health">
      <span className="health-pill">
        <StatusDot tone={health?.db === "connected" ? "ok" : "warn"} />
        <span className="font-medium">Postgres</span>
        <span className="muted font-mono text-[11.5px]">{health?.db ?? "checking…"}</span>
      </span>

      <span className="health-pill">
        <StatusDot tone={health?.redis?.ok ? "ok" : health?.redis?.configured ? "err" : "warn"} />
        <span className="font-medium">Redis / BullMQ</span>
        <span className="muted font-mono text-[11.5px]">
          {health?.redis?.ok
            ? `${health.redis.latencyMs ?? 0}ms`
            : health?.redis?.configured
              ? "offline"
              : "fallback"}
        </span>
      </span>

      <span className="health-pill">
        <StatusDot tone={health?.searchEngine?.ok ? "ok" : "err"} />
        <span className="font-medium">
          {health?.searchEngine?.engine === "meilisearch" ? "Meilisearch" : "Search"}
        </span>
        <span className="muted font-mono text-[11.5px]">
          {health?.searchEngine?.engine === "meilisearch"
            ? `${fmtInt(health.searchEngine.documents ?? 0)} docs · ${health.searchEngine.latencyMs ?? 0}ms`
            : "pg_trgm"}
        </span>
      </span>

      <span className="health-pill">
        <StatusDot tone={health?.storage?.r2Configured ? "ok" : "warn"} />
        <span className="font-medium">Cloudflare R2</span>
        <span className="muted font-mono text-[11.5px]">
          {health?.storage?.r2Configured ? "active" : "off"}
        </span>
      </span>

      <span className="health-pill">
        <StatusDot tone={health?.worker?.online ? "ok" : "err"} pulse={Boolean(health?.worker?.currentJobName)} />
        <span className="font-medium">Worker</span>
        <span className="muted font-mono text-[11.5px]">
          {health?.worker?.online
            ? health.worker.currentJobName
              ? `running ${health.worker.currentJobName}`
              : "online · idle"
            : "offline"}
        </span>
      </span>
    </div>
  );
}

export function LiveEventFeed() {
  const [events, setEvents] = useState<LiveEvent[]>([]);
  const [streamState, setStreamState] = useState<"connecting" | "live" | "closed">("connecting");

  useEffect(() => {
    if (typeof EventSource === "undefined") return;
    const es = new EventSource("/api/v1/stream");
    const push = (type: string, raw: string) => {
      try {
        const parsed = JSON.parse(raw) as { payload?: Record<string, unknown>; ts?: string } & Record<string, unknown>;
        const payload = (parsed.payload && typeof parsed.payload === "object" ? parsed.payload : parsed) as Record<string, unknown>;
        const { summary, lotNumber } = summarizeEvent(type, payload);
        setEvents((prev) =>
          [
            {
              id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              type,
              summary,
              ts: new Date(parsed.ts || Date.now()).toLocaleTimeString(),
              lotNumber,
            },
            ...prev,
          ].slice(0, 18)
        );
      } catch {
        /* ignore malformed frame */
      }
    };

    es.addEventListener("ready", (e) => {
      setStreamState("live");
      push("ready", (e as MessageEvent).data);
    });
    for (const ev of ["job.queued", "job.started", "job.finished", "catalog.synced", "bid.updated", "lot.sold"]) {
      es.addEventListener(ev, (e) => push(ev, (e as MessageEvent).data));
    }
    es.onerror = () => {
      setStreamState(es.readyState === EventSource.CLOSED ? "closed" : "connecting");
    };
    return () => es.close();
  }, []);

  return (
    <div className="card" style={{ padding: 0 }}>
      <div className="flex items-center justify-between border-b border-[var(--line)] px-4 py-3">
        <div className="flex items-center gap-2">
          <StatusDot tone={streamState === "live" ? "ok" : "warn"} pulse={streamState === "live"} />
          <span className="text-[13.5px] font-semibold tracking-[-0.015em]">Live Event Stream</span>
        </div>
        <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[var(--fg-faint)]">
          <Radio size={12} />
          SSE · {streamState}
        </span>
      </div>
      {events.length === 0 ? (
        <div className="px-4 py-8 text-center text-[12.5px] text-[var(--fg-muted)]">
          Listening on <span className="mono">/api/v1/stream</span> for crawl, bid, and sold events…
        </div>
      ) : (
        <div className="sse-feed">
          {events.map((ev) => (
            <div key={ev.id} className="sse-row">
              <div className="flex min-w-0 items-center gap-2.5">
                <span
                  className={`badge ${
                    ev.type === "lot.sold"
                      ? "good"
                      : ev.type === "bid.updated"
                        ? "warn"
                        : ev.type === "catalog.synced"
                          ? "info"
                          : "neutral"
                  }`}
                >
                  {ev.type}
                </span>
                <span className="truncate text-[12.5px] text-[var(--fg)]">{ev.summary}</span>
              </div>
              <div className="flex shrink-0 items-center gap-2.5">
                {ev.lotNumber && (
                  <Link href={`/lots?q=${encodeURIComponent(ev.lotNumber)}`} className="text-[12px]">
                    Inspect
                  </Link>
                )}
                <span className="font-mono text-[11px] text-[var(--fg-faint)]">{ev.ts}</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Backwards-compatible default composite export. */
export function LiveTelemetry() {
  return (
    <div className="mb-5 space-y-4">
      <HealthStrip />
      <LiveEventFeed />
    </div>
  );
}
