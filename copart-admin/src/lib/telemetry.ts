/**
 * Lightweight zero-dependency observability primitives:
 *  - W3C Trace Context (`traceparent`) parsing & span generation
 *  - Non-blocking OpenTelemetry OTLP/HTTP JSON span exporter (when OTEL_EXPORTER_OTLP_ENDPOINT is set)
 *  - Non-blocking Sentry Envelope error reporter (when SENTRY_DSN is set)
 *  - In-process Prometheus exposition metrics registry
 *
 * Pure TypeScript (no server-only / DB imports) so Node 26 unit tests can test it directly.
 */
import { randomBytes } from "node:crypto";

export type TraceContext = {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  traceparent: string;
};

const TRACEPARENT_RE = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/i;

export function parseOrCreateTraceContext(headerValue: string | null | undefined): TraceContext {
  const m = headerValue ? TRACEPARENT_RE.exec(headerValue.trim()) : null;
  const traceId = m ? m[1].toLowerCase() : randomBytes(16).toString("hex");
  const parentSpanId = m ? m[2].toLowerCase() : null;
  const flags = m ? m[3].toLowerCase() : "01";
  const spanId = randomBytes(8).toString("hex");
  return {
    traceId,
    spanId,
    parentSpanId,
    traceparent: `00-${traceId}-${spanId}-${flags}`,
  };
}

/** Normalize dynamic path segments (lot numbers, VINs, UUIDs) to avoid metric cardinality explosion. */
export function normalizeMetricRoute(pathname: string): string {
  return pathname
    .replace(/\/lots\/\d{5,14}(\/|$)/g, "/lots/:lotNumber$1")
    .replace(/\/vin\/[A-Za-z0-9]{11,20}(\/|$)/g, "/vin/:vin$1")
    .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\/|$)/gi, "/:id$1")
    .replace(/\/c[a-z0-9]{20,30}(\/|$)/g, "/:id$1");
}

type MetricsStore = {
  startedAt: number;
  httpRequests: Map<string, number>;
  httpDurationSumMs: Map<string, number>;
  cacheHits: number;
  cacheMisses: number;
  rateLimitRejections: number;
  errorsTotal: number;
};

const g = globalThis as unknown as { __copartMetrics?: MetricsStore };

function getStore(): MetricsStore {
  if (!g.__copartMetrics) {
    g.__copartMetrics = {
      startedAt: Date.now(),
      httpRequests: new Map(),
      httpDurationSumMs: new Map(),
      cacheHits: 0,
      cacheMisses: 0,
      rateLimitRejections: 0,
      errorsTotal: 0,
    };
  }
  return g.__copartMetrics;
}

export function recordHttpMetric(
  method: string,
  pathname: string,
  status: number,
  durationMs: number
) {
  const s = getStore();
  const route = normalizeMetricRoute(pathname);
  const statusClass = `${Math.floor(status / 100)}xx`;
  const key = `${method.toUpperCase()}|${route}|${status}|${statusClass}`;
  s.httpRequests.set(key, (s.httpRequests.get(key) ?? 0) + 1);
  s.httpDurationSumMs.set(key, (s.httpDurationSumMs.get(key) ?? 0) + Math.max(0, durationMs));
  if (status >= 500) s.errorsTotal++;
}

export function recordCacheMetric(hit: boolean) {
  const s = getStore();
  if (hit) s.cacheHits++;
  else s.cacheMisses++;
}

export function recordRateLimitMetric() {
  getStore().rateLimitRejections++;
}

function escLabel(v: string): string {
  return v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

export function renderPrometheusMetrics(extraGauges: Record<string, number> = {}): string {
  const s = getStore();
  const lines: string[] = [];

  lines.push("# HELP copart_process_uptime_seconds API process uptime in seconds");
  lines.push("# TYPE copart_process_uptime_seconds gauge");
  lines.push(`copart_process_uptime_seconds ${((Date.now() - s.startedAt) / 1000).toFixed(2)}`);

  const mem = process.memoryUsage();
  lines.push("# HELP copart_process_resident_memory_bytes Resident set size in bytes");
  lines.push("# TYPE copart_process_resident_memory_bytes gauge");
  lines.push(`copart_process_resident_memory_bytes ${mem.rss}`);

  lines.push("# HELP copart_http_requests_total Total API HTTP requests");
  lines.push("# TYPE copart_http_requests_total counter");
  for (const [key, count] of s.httpRequests.entries()) {
    const [method, route, status, statusClass] = key.split("|");
    lines.push(
      `copart_http_requests_total{method="${escLabel(method)}",route="${escLabel(route)}",status="${escLabel(status)}",status_class="${escLabel(statusClass)}"} ${count}`
    );
  }

  lines.push("# HELP copart_http_request_duration_ms_sum Total HTTP request duration in milliseconds");
  lines.push("# TYPE copart_http_request_duration_ms_sum counter");
  for (const [key, sum] of s.httpDurationSumMs.entries()) {
    const [method, route, status] = key.split("|");
    lines.push(
      `copart_http_request_duration_ms_sum{method="${escLabel(method)}",route="${escLabel(route)}",status="${escLabel(status)}"} ${sum.toFixed(2)}`
    );
  }

  lines.push("# HELP copart_cache_requests_total Redis cache hits and misses");
  lines.push("# TYPE copart_cache_requests_total counter");
  lines.push(`copart_cache_requests_total{result="hit"} ${s.cacheHits}`);
  lines.push(`copart_cache_requests_total{result="miss"} ${s.cacheMisses}`);

  lines.push("# HELP copart_rate_limit_rejections_total Total HTTP 429 rate-limit rejections");
  lines.push("# TYPE copart_rate_limit_rejections_total counter");
  lines.push(`copart_rate_limit_rejections_total ${s.rateLimitRejections}`);

  lines.push("# HELP copart_http_errors_5xx_total Total HTTP 5xx server errors");
  lines.push("# TYPE copart_http_errors_5xx_total counter");
  lines.push(`copart_http_errors_5xx_total ${s.errorsTotal}`);

  for (const [name, value] of Object.entries(extraGauges)) {
    if (!Number.isFinite(value)) continue;
    lines.push(`# TYPE ${name} gauge`);
    lines.push(`${name} ${value}`);
  }

  return lines.join("\n") + "\n";
}

/** Fire-and-forget OTLP/HTTP JSON span export when OTEL_EXPORTER_OTLP_ENDPOINT is configured. */
export function exportOtlpSpan(span: {
  trace: TraceContext;
  name: string;
  startTimeMs: number;
  endTimeMs: number;
  statusCode: number;
  attributes?: Record<string, string | number | boolean>;
}) {
  const endpoint = (process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? "").trim().replace(/\/+$/, "");
  if (!endpoint) return;
  const target = endpoint.endsWith("/v1/traces") ? endpoint : `${endpoint}/v1/traces`;

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const rawHeaders = (process.env.OTEL_EXPORTER_OTLP_HEADERS ?? "").trim();
  if (rawHeaders) {
    for (const part of rawHeaders.split(",")) {
      const idx = part.indexOf("=");
      if (idx > 0) {
        headers[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
      }
    }
  }

  const attributes = Object.entries(span.attributes ?? {}).map(([key, val]) => ({
    key,
    value:
      typeof val === "number"
        ? { doubleValue: val }
        : typeof val === "boolean"
          ? { boolValue: val }
          : { stringValue: String(val) },
  }));

  const payload = {
    resourceSpans: [
      {
        resource: {
          attributes: [
            {
              key: "service.name",
              value: { stringValue: process.env.OTEL_SERVICE_NAME || "copart-api" },
            },
          ],
        },
        scopeSpans: [
          {
            scope: { name: "copart-api", version: "1.0.0" },
            spans: [
              {
                traceId: span.trace.traceId,
                spanId: span.trace.spanId,
                ...(span.trace.parentSpanId
                  ? { parentSpanId: span.trace.parentSpanId }
                  : {}),
                name: span.name,
                kind: 2, // SPAN_KIND_SERVER
                startTimeUnixNano: String(BigInt(Math.trunc(span.startTimeMs)) * 1_000_000n),
                endTimeUnixNano: String(BigInt(Math.trunc(span.endTimeMs)) * 1_000_000n),
                attributes,
                status: { code: span.statusCode >= 500 ? 2 : 1 },
              },
            ],
          },
        ],
      },
    ],
  };

  fetch(target, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(2500),
  }).catch(() => {});
}

export function parseSentryDsn(dsn: string): {
  envelopeUrl: string;
  publicKey: string;
} | null {
  try {
    const u = new URL(dsn.trim());
    const publicKey = u.username;
    const projectId = u.pathname.replace(/^\/+|\/+$/g, "");
    if (!publicKey || !projectId) return null;
    const basePath = u.pathname.split("/").slice(0, -1).join("/");
    return {
      envelopeUrl: `${u.protocol}//${u.host}${basePath}/api/${projectId}/envelope/`,
      publicKey,
    };
  } catch {
    return null;
  }
}

/** Fire-and-forget Sentry error envelope capture when SENTRY_DSN is configured. */
export function captureException(
  err: unknown,
  context: Record<string, unknown> = {}
) {
  const dsnRaw = (process.env.SENTRY_DSN ?? "").trim();
  if (!dsnRaw) return;
  const parsed = parseSentryDsn(dsnRaw);
  if (!parsed) return;

  const error = err instanceof Error ? err : new Error(String(err));
  const eventId = randomBytes(16).toString("hex");
  const header = JSON.stringify({
    event_id: eventId,
    sent_at: new Date().toISOString(),
    dsn: dsnRaw,
  });
  const itemHeader = JSON.stringify({ type: "event" });
  const eventPayload = JSON.stringify({
    event_id: eventId,
    timestamp: Date.now() / 1000,
    level: "error",
    platform: "node",
    environment: process.env.NODE_ENV || "production",
    server_name: process.env.RENDER_SERVICE_NAME || "copart-api",
    exception: {
      values: [
        {
          type: error.name || "Error",
          value: error.message || "Unhandled error",
        },
      ],
    },
    extra: context,
  });

  fetch(parsed.envelopeUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-sentry-envelope",
      "X-Sentry-Auth": `Sentry sentry_version=7, sentry_client=copart-api/1.0, sentry_key=${parsed.publicKey}`,
    },
    body: `${header}\n${itemHeader}\n${eventPayload}\n`,
    signal: AbortSignal.timeout(3000),
  }).catch(() => {});
}
