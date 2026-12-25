/**
 * Alert evaluation.
 *
 * Two conditions, both evaluated after a scrape sync:
 *   - a watched lot's current bid is at or under its target price
 *   - a saved search with alerts on gained lots it had not matched before
 *
 * Plain ESM, like `filters.mjs`, because the worker image ships `shared/` but
 * not `src/`.
 */
import { buildLotWhere } from "./filters.mjs";
import { deliverWithRetry } from "./notify.mjs";

/** YYYY-MM-DD in UTC: the dedupe window is a day, matching how often bids move. */
function utcDay(d = new Date()) {
  return d.toISOString().slice(0, 10);
}

function money(v) {
  const n = Number(v);
  return Number.isFinite(n) ? `$${n.toLocaleString("en-US")}` : "—";
}

/** @typedef {{created: number, sent: number, failed: number, skipped: number, errors: string[]}} AlertRun */

/**
 * Create an alert unless the same condition already fired today.
 *
 * Returns the created alert, or null when the dedupe key already exists. Using
 * the unique index for this (rather than a read-then-write) avoids a race
 * between two concurrent scrapes firing the same alert twice.
 */
async function createOnce(db, data) {
  const existing = await db.alert.findUnique({ where: { dedupeKey: data.dedupeKey } });
  if (existing) return null;
  try {
    return await db.alert.create({ data: { ...data, error: null } });
  } catch {
    // Unique violation from a concurrent writer: not an error, just a skip.
    return null;
  }
}

/** Deliver every unsent alert for a user, recording the outcome on the row. */
async function flush(db, send, userId, alerts, out) {
  if (!alerts.length) return;
  const hooks = await db.webhook.findMany({
    where: { userId, enabled: true },
    take: 5,
  });
  if (!hooks.length) {
    // Left unsent on purpose: the Alert row is the in-app record, and the user
    // may add a channel later.
    out.skipped += alerts.length;
    return;
  }
  for (const a of alerts) {
    let ok = false;
    let err;
    for (const h of hooks) {
      if (Array.isArray(h.events) && h.events.length > 0 && !h.events.includes(a.kind)) {
        continue;
      }
      const deliveryOpts = {
        event: a.kind,
        data: { alertId: a.id, subject: a.subject },
        onAttempt: async (info) => {
          if (!db.webhookDelivery) return;
          await db.webhookDelivery
            .create({
              data: {
                webhookId: h.id,
                event: a.kind,
                status: info.ok ? "success" : "failed",
                statusCode: info.status ?? null,
                attempt: info.attempt,
                durationMs: info.durationMs,
                error: info.error ? String(info.error).slice(0, 300) : null,
              },
            })
            .catch(() => {});
        },
      };
      const r =
        typeof send === "function" && send.name !== "deliver"
          ? await send(
              { kind: h.kind, url: h.url, chatId: h.chatId, secret: h.secret ?? null },
              a.title,
              a.body ?? "",
              deliveryOpts
            )
          : await deliverWithRetry(
              { kind: h.kind, url: h.url, chatId: h.chatId, secret: h.secret ?? null },
              a.title,
              a.body ?? "",
              deliveryOpts
            );
      if (r.ok) {
        ok = true;
        break; // one successful channel is enough per alert
      }
      err = r.error;
    }
    await db.alert.update({
      where: { id: a.id },
      data: ok
        ? { sentAt: new Date(), error: null }
        : { error: String(err ?? "failed").slice(0, 300) },
    });
    if (ok) out.sent++;
    else {
      out.failed++;
      if (err) out.errors.push(err);
    }
  }
}

/** Turn a saved search's stored flat object back into query params. */
export function searchParams(filters) {
  const params = new URLSearchParams();
  const f = filters ?? {};
  for (const [k, v] of Object.entries(f)) {
    for (const one of Array.isArray(v) ? v : [v]) params.append(k, String(one));
  }
  // An alert is about whether anything matches, not about how it was sorted.
  params.delete("sort");
  params.delete("dir");
  return params;
}

/**
 * Evaluate both alert conditions.
 *
 * `via` is recorded in the dedupe key so a manual test and a scheduled run
 * cannot suppress each other.
 *
 * @returns {Promise<AlertRun>}
 */
export async function evaluateAlerts(db, send, opts = {}) {
  /** @type {AlertRun} */
  const out = { created: 0, sent: 0, failed: 0, skipped: 0, errors: [] };
  const day = utcDay();
  const via = opts.via ?? "run";
  const userFilter = opts.onlyUserId ? { userId: opts.onlyUserId } : {};

  // --- 1. watched lots: target price, bid change, buy-now drop, auction soon, sold ---
  const watches = await db.watch.findMany({
    where: { ...userFilter },
    include: {
      lot: {
        include: {
          prices: {
            orderBy: { observedAt: "desc" },
            take: 2,
            select: { currentBid: true, buyNow: true, observedAt: true },
          },
        },
      },
    },
    take: 2000,
  });

  const nowMs = Date.now();
  const created = [];
  for (const w of watches) {
    const lot = w.lot;
    if (!lot) continue;
    const label = [lot.year, lot.make, lot.model].filter(Boolean).join(" ") || lot.lotNumber;
    const bid = Number(lot.currentBid);
    const target = w.targetPrice !== null ? Number(w.targetPrice) : NaN;

    // 1a. Target price met
    if (Number.isFinite(bid) && Number.isFinite(target) && bid > 0 && bid <= target) {
      const alert = await createOnce(db, {
        userId: w.userId,
        kind: "watch_target",
        subject: w.lotNumber,
        title: `Lot ${w.lotNumber} is at ${money(bid)} (target ${money(target)})`,
        body: label,
        dedupeKey: `watch:${w.userId}:${w.lotNumber}:${day}:${via}`,
      });
      if (alert) {
        created.push(alert);
        out.created++;
      }
    }

    // 1b. Bid changed since previous observation
    const pts = lot.prices ?? [];
    if (pts.length >= 2 && pts[0].currentBid !== pts[1].currentBid) {
      const alert = await createOnce(db, {
        userId: w.userId,
        kind: "bid_changed",
        subject: w.lotNumber,
        title: `Bid moved on lot ${w.lotNumber}: ${money(pts[1].currentBid)} → ${money(pts[0].currentBid)}`,
        body: label,
        dedupeKey: `bid_changed:${w.userId}:${w.lotNumber}:${pts[0].currentBid}:${day}:${via}`,
      });
      if (alert) {
        created.push(alert);
        out.created++;
      }
    }

    // 1c. Buy-Now price dropped
    if (
      pts.length >= 2 &&
      pts[0].buyNow &&
      pts[1].buyNow &&
      pts[0].buyNow < pts[1].buyNow
    ) {
      const alert = await createOnce(db, {
        userId: w.userId,
        kind: "buy_now_dropped",
        subject: w.lotNumber,
        title: `Buy Now dropped on lot ${w.lotNumber}: ${money(pts[1].buyNow)} → ${money(pts[0].buyNow)}`,
        body: label,
        dedupeKey: `buy_now_dropped:${w.userId}:${w.lotNumber}:${pts[0].buyNow}:${day}:${via}`,
      });
      if (alert) {
        created.push(alert);
        out.created++;
      }
    }

    // 1d. Auction starting within next 60 minutes
    if (lot.auctionDate) {
      const auctionMs = Date.parse(lot.auctionDate);
      if (Number.isFinite(auctionMs) && auctionMs > nowMs && auctionMs - nowMs <= 60 * 60_000) {
        const mins = Math.max(1, Math.round((auctionMs - nowMs) / 60_000));
        const alert = await createOnce(db, {
          userId: w.userId,
          kind: "auction_starting_soon",
          subject: w.lotNumber,
          title: `Auction starting in ~${mins}m for lot ${w.lotNumber}`,
          body: `${label} · current bid ${money(bid)}`,
          dedupeKey: `auction_soon:${w.userId}:${w.lotNumber}:${day}:${via}`,
        });
        if (alert) {
          created.push(alert);
          out.created++;
        }
      }
    }

    // 1e. Lot marked sold
    if (lot.soldPrice && lot.soldPrice > 0) {
      const alert = await createOnce(db, {
        userId: w.userId,
        kind: "lot_sold",
        subject: w.lotNumber,
        title: `Lot ${w.lotNumber} sold for ${money(lot.soldPrice)}`,
        body: label,
        dedupeKey: `lot_sold:${w.userId}:${w.lotNumber}:${lot.soldPrice}`,
      });
      if (alert) {
        created.push(alert);
        out.created++;
      }
    }
  }

  // --- 2. saved searches with alerts on ------------------------------------
  const searches = await db.savedSearch.findMany({
    where: { ...userFilter, alertsOn: true },
    take: 200,
  });

  for (const s of searches) {
    let count = 0;
    try {
      count = await db.lot.count({ where: buildLotWhere(searchParams(s.filters)) });
    } catch (e) {
      out.errors.push(`search ${s.id}: ${e instanceof Error ? e.message : "query failed"}`);
      continue;
    }
    if (count <= 0) continue;
    const alert = await createOnce(db, {
      userId: s.userId,
      kind: "search_match",
      subject: s.id,
      title: `${count.toLocaleString("en-US")} lots match "${s.name}"`,
      body: "Open the catalog to see the current matches.",
      // Count is part of the key: a search that gains matching lots alerts
      // again, while an unchanged one stays quiet.
      dedupeKey: `search:${s.userId}:${s.id}:${count}:${day}:${via}`,
    });
    if (alert) {
      created.push(alert);
      out.created++;
    }
  }

  // Group by user so each flush uses that user's own channels.
  /** @type {Map<string, any[]>} */
  const byUser = new Map();
  for (const a of created) {
    const list = byUser.get(a.userId) ?? [];
    list.push(a);
    byUser.set(a.userId, list);
  }
  for (const [userId, alerts] of byUser) {
    await flush(db, send, userId, alerts, out);
  }

  return out;
}
