"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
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

export function LiveTelemetry() {
  const [health, setHealth] = useState<HealthPayload | null>(null);
  const [events, setEvents] = useState<LiveEvent[]>([]);
  const [streamState, setStreamState] = useState<"connecting" | "live" | "closed">("connecting");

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

  useEffect(() => {
    if (typeof EventSource === "undefined") return;
    const es = new EventSource("/api/v1/stream");
    const push = (type: string, raw: string) => {
      try {
        const parsed = JSON.parse(raw) as { payload?: Record<string, unknown>; ts?: string } & Record<string, unknown>;
        const payload = (parsed.payload && typeof parsed.payload === "object" ? parsed.payload : parsed) as Record<string, unknown>;
        const { summary, lotNumber } = summarizeEvent(type, payload);
        setEvents((prev) => [
          {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            type,
            summary,
            ts: new Date(parsed.ts || Date.now()).toLocaleTimeString(),
            lotNumber,
          },
          ...prev,
        ].slice(0, 15));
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
    <div style={{ marginBottom: 16 }}>
      <div className="health-strip" aria-label="Infrastructure health">
        <span className="health-pill">
          <i className={`live-dot ${health?.db === "connected" ? "ok" : "warn"}`} />
          <strong>Postgres</strong>
          <span className="muted">{health?.db ?? "checking…"}</span>
        </span>

        <span className="health-pill">
          <i className={`live-dot ${health?.redis?.ok ? "ok" : health?.redis?.configured ? "err" : "warn"}`} />
          <strong>Redis / BullMQ</strong>
          <span className="muted num">
            {health?.redis?.ok
              ? `ok · ${health.redis.latencyMs ?? 0}ms`
              : health?.redis?.configured
                ? "offline"
                : "fallback"}
          </span>
        </span>

        <span className="health-pill">
          <i className={`live-dot ${health?.searchEngine?.ok ? "ok" : "err"}`} />
          <strong>{health?.searchEngine?.engine === "meilisearch" ? "Meilisearch" : "Search"}</strong>
          <span className="muted num">
            {health?.searchEngine?.engine === "meilisearch"
              ? `${fmtInt(health.searchEngine.documents ?? 0)} docs · ${health.searchEngine.latencyMs ?? 0}ms`
              : "pg_trgm"}
          </span>
        </span>

        <span className="health-pill">
          <i className={`live-dot ${health?.storage?.r2Configured ? "ok" : "warn"}`} />
          <strong>Cloudflare R2</strong>
          <span className="muted">{health?.storage?.r2Configured ? "active" : "off"}</span>
        </span>

        <span className="health-pill">
          <i className={`live-dot ${health?.worker?.online ? "ok" : "err"}`} />
          <strong>Worker</strong>
          <span className="muted">
            {health?.worker?.online
              ? health.worker.currentJobName
                ? `running ${health.worker.currentJobName}`
                : "online (idle)"
              : "offline"}
          </span>
        </span>
      </div>

      <div className="card" style={{ padding: 0 }}>
        <div
          className="row"
          style={{
            justifyContent: "space-between",
            padding: "10px 16px",
            borderBottom: "1px solid var(--line)",
          }}
        >
          <div className="row" style={{ gap: 8 }}>
            <i className={`live-dot ${streamState === "live" ? "ok" : "warn"}`} />
            <strong style={{ fontSize: 12.5 }}>Live platform stream (SSE)</strong>
          </div>
          <span className="faint mono" style={{ fontSize: 11 }}>
            /api/v1/stream · {streamState}
          </span>
        </div>
        {events.length === 0 ? (
          <div style={{ padding: "12px 16px" }} className="muted">
            Listening for real-time job, catalog sync, bid tick, and sold events…
          </div>
        ) : (
          <div className="sse-feed">
            {events.map((ev) => (
              <div key={ev.id} className="sse-row">
                <div className="row" style={{ gap: 8, minWidth: 0 }}>
                  <span
                    className={`badge ${
                      ev.type === "lot.sold"
                        ? "ok"
                        : ev.type === "bid.updated"
                          ? "warn"
                          : "neutral"
                    }`}
                  >
                    {ev.type}
                  </span>
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {ev.summary}
                  </span>
                </div>
                <div className="row" style={{ gap: 8, flex: "0 0 auto" }}>
                  {ev.lotNumber && (
                    <Link href={`/lots?lot=${encodeURIComponent(ev.lotNumber)}`} style={{ fontSize: 11.5 }}>
                      Inspect
                    </Link>
                  )}
                  <span className="faint mono" style={{ fontSize: 11 }}>{ev.ts}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
