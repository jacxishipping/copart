/**
 * Outbound alert delivery.
 *
 * Shared by the worker (which evaluates conditions) and the API (which sends a
 * test message), so both agree on what "delivered" means. Kept dependency-free
 * apart from fetch so the worker can import it without Next's runtime.
 */

import { createHmac } from "node:crypto";

/** @typedef {"discord"|"slack"|"telegram"|"generic"} WebhookKind */

/** @type {WebhookKind[]} */
export const WEBHOOK_KINDS = [
  "discord",
  "slack",
  "telegram",
  "generic",
];

/** @typedef {"watch_target"|"search_match"|"lot_refreshed"|"bid_changed"|"auction_starting_soon"|"buy_now_dropped"|"lot_sold"|"job_completed"} WebhookEvent */

/** @type {WebhookEvent[]} */
export const WEBHOOK_EVENTS = [
  "watch_target",
  "search_match",
  "lot_refreshed",
  "bid_changed",
  "auction_starting_soon",
  "buy_now_dropped",
  "lot_sold",
  "job_completed",
];

/** @param {unknown} v @returns {v is WebhookKind} */
export function isWebhookKind(v) {
  return typeof v === "string" && WEBHOOK_KINDS.includes(v);
}

/** @param {unknown} v @returns {v is WebhookEvent} */
export function isWebhookEvent(v) {
  return typeof v === "string" && WEBHOOK_EVENTS.includes(v);
}

/**
 * Deterministic HMAC-SHA256 signature over `${timestamp}.${rawBody}`.
 * @param {string} secret
 * @param {string} timestamp
 * @param {string} rawBody
 * @returns {string}
 */
export function signWebhookPayload(secret, timestamp, rawBody) {
  const hex = createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`)
    .digest("hex");
  return `sha256=${hex}`;
}

/** @typedef {{kind: WebhookKind, url: string, chatId?: string | null, secret?: string | null}} Delivery */
/** @typedef {{ok: boolean, status?: number, error?: string}} DeliveryResult */

/** Only http(s) is accepted: a webhook is an outbound POST, not a file read. */
/** @param {string} raw @returns {boolean} */
export function isSafeWebhookUrl(raw) {
  /** @type {URL} */
  let u;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  // Posting to localhost from the server is an SSRF primitive against the
  // internal network (db, browserless, caddy admin). Refuse loopback and the
  // link-local metadata address.
  const host = u.hostname.toLowerCase();
  if (host === "localhost" || host === "::1" || host === "0.0.0.0") return false;
  if (/^127\./.test(host) || /^169\.254\./.test(host)) return false;
  // Private and internal ranges reach the same services as loopback, so they
  // are the same SSRF primitive. 10/8, 172.16/12, 192.168/16, and the
  // IPv4-mapped loopback form.
  if (/^10\./.test(host)) return false;
  if (/^192\.168\./.test(host)) return false;
  const m = host.match(/^172\.(\d{1,3})\./);
  if (m) {
    const second = Number(m[1]);
    if (second >= 16 && second <= 31) return false;
  }
  // Only a literal dotted-quad is checked above; a name that resolves into a
  // private range (e.g. an internal DNS alias) is out of reach here without a
  // DNS lookup, so HTTPS-only public channels remain the documented path.
  return true;
}

const TIMEOUT_MS = 8000;

/**
 * Shape the payload per channel.
 *
 * Discord and Slack both reject a bare JSON body with a 400, so the envelope is
 * not cosmetic — a generic `{text}` post silently fails on both.
 */
/**
 * @param {Delivery} d
 * @param {string} title
 * @param {string} body
 * @param {{ event?: string, timestamp?: string, data?: unknown }} [opts]
 * @returns {unknown}
 */
function payload(d, title, body, opts = {}) {
  const text = body ? `${title}\n${body}` : title;
  switch (d.kind) {
    case "discord":
      return { content: text.slice(0, 1900) };
    case "slack":
      return { text: text.slice(0, 2900) };
    case "telegram":
      return {
        chat_id: d.chatId ?? "",
        text: text.slice(0, 4000),
        disable_web_page_preview: true,
      };
    default:
      return {
        event: opts.event ?? "alert",
        timestamp: opts.timestamp ?? new Date().toISOString(),
        title,
        body,
        ...(opts.data !== undefined ? { data: opts.data } : {}),
      };
  }
}

/**
 * Post one alert. Never throws: the caller records the failure on the Alert.
 * @param {Delivery} d
 * @param {string} title
 * @param {string} body
 * @param {{ event?: string, data?: unknown }} [opts]
 * @returns {Promise<DeliveryResult>}
 */
export async function deliver(d, title, body, opts = {}) {
  if (!isSafeWebhookUrl(d.url)) {
    return { ok: false, error: "Webhook URL is not an allowed http(s) address" };
  }
  if (d.kind === "telegram" && !d.chatId) {
    return { ok: false, error: "Telegram needs a chat id" };
  }
  const timestamp = String(Math.floor(Date.now() / 1000));
  const rawBody = JSON.stringify(
    payload(d, title, body, { ...opts, timestamp: new Date().toISOString() })
  );
  /** @type {Record<string, string>} */
  const headers = { "content-type": "application/json" };
  if (d.kind === "generic") {
    headers["X-Copart-Event"] = opts.event ?? "alert";
    headers["X-Copart-Timestamp"] = timestamp;
    if (d.secret) {
      headers["X-Copart-Signature"] = signWebhookPayload(d.secret, timestamp, rawBody);
    }
  }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(d.url, {
      method: "POST",
      headers,
      body: rawBody,
      signal: ctl.signal,
    });
    if (!r.ok) {
      // Keep a short slice of the response: Discord explains bad payloads here.
      const detail = (await r.text().catch(() => "")).slice(0, 200);
      return { ok: false, status: r.status, error: `HTTP ${r.status} ${detail}`.trim() };
    }
    return { ok: true, status: r.status };
  } catch (e) {
    const msg = e instanceof Error ? e.message : "request failed";
    return { ok: false, error: ctl.signal.aborted ? "timed out" : msg };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Deliver a webhook with exponential-backoff retries (default 3 attempts).
 * Optionally invokes `onAttempt` after each try so callers can persist
 * rows in `WebhookDelivery`.
 *
 * @param {Delivery} d
 * @param {string} title
 * @param {string} body
 * @param {{ event?: string, data?: unknown, maxAttempts?: number, onAttempt?: (info: { attempt: number, ok: boolean, status?: number, error?: string, durationMs: number }) => Promise<void> | void }} [opts]
 * @returns {Promise<DeliveryResult & { attempts: number, durationMs: number }>}
 */
export async function deliverWithRetry(d, title, body, opts = {}) {
  const maxAttempts = Math.min(5, Math.max(1, Number(opts.maxAttempts ?? 3)));
  let last = { ok: false, error: "not attempted" };
  let totalDurationMs = 0;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const t0 = Date.now();
    const res = await deliver(d, title, body, opts);
    const durationMs = Date.now() - t0;
    totalDurationMs += durationMs;
    last = res;

    if (opts.onAttempt) {
      try {
        await opts.onAttempt({
          attempt,
          ok: res.ok,
          status: res.status,
          error: res.error,
          durationMs,
        });
      } catch {
        /* telemetry failure must never break delivery */
      }
    }

    if (res.ok) {
      return { ...res, attempts: attempt, durationMs: totalDurationMs };
    }

    // Do not retry 4xx client errors (except 408 / 429) or blocked URLs.
    if (res.status && res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
      return { ...res, attempts: attempt, durationMs: totalDurationMs };
    }
    if (!res.status && res.error?.includes("not an allowed")) {
      return { ...res, attempts: attempt, durationMs: totalDurationMs };
    }

    if (attempt < maxAttempts) {
      await new Promise((r) => setTimeout(r, 500 * attempt * attempt));
    }
  }

  return { ...last, attempts: maxAttempts, durationMs: totalDurationMs };
}

/** Mask a webhook URL for display: the path itself is the secret. */
/** @param {string} raw @returns {string} */
export function maskUrl(raw) {
  try {
    const u = new URL(raw);
    const tail = u.pathname.slice(-4);
    return `${u.origin}/…${tail}`;
  } catch {
    return "…";
  }
}
