#!/usr/bin/env node
/**
 * Import the scraper's SQLite database into Postgres.
 *
 *   DATABASE_URL=postgres://... node scripts/import-sqlite.mjs [path/to/copart.db]
 *
 * Streams in batches so a 360 MB database does not exhaust memory.
 * Idempotent: upserts on primary keys, so re-running is safe.
 *
 * Pass --since <ISO timestamp> to sync only rows the last scrape touched
 * (lots.scraped_at >= since). The worker uses this after each job: a full
 * re-import of 462k lots takes ~9 minutes, which is far too slow per run.
 */
import { createRequire } from "node:module";
import { PrismaClient } from "@prisma/client";

const require = createRequire(import.meta.url);
const Database = require("better-sqlite3");

const SRC = process.argv[2] || "data/copart.db";
const sinceIdx = process.argv.indexOf("--since");
const SINCE = sinceIdx > -1 ? process.argv[sinceIdx + 1] : null;
const BATCH = 1000;

const prisma = new PrismaClient();
// Copy the catalog to a writable temp file first: better-sqlite3 cannot open a
// database that lives on a read-only bind mount (SQLITE_CANTOPEN), even with
// readonly:true.
const { copyFileSync, existsSync, rmSync } = await import("node:fs");
const { tmpdir } = await import("node:os");
const { join } = await import("node:path");
const LOCAL = join(tmpdir(), `import-${process.pid}.db`);
copyFileSync(SRC, LOCAL);
// SQLite runs in WAL mode: copy sidecar -wal and -shm files so recent uncommitted/uncheckpointed
// transactions (and newly created tables) are visible in the snapshot.
for (const suffix of ["-wal", "-shm"]) {
  if (existsSync(`${SRC}${suffix}`)) {
    try {
      copyFileSync(`${SRC}${suffix}`, `${LOCAL}${suffix}`);
    } catch {
      /* ignore if checkpointed away between existsSync and copy */
    }
  }
}
// Open read-write on our private temp copy so SQLite can replay WAL cleanly.
const sqlite = new Database(LOCAL, { fileMustExist: true });

const num = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const str = (v) => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s === "" ? null : s;
};

/**
 * auctionDate is a TEXT column, so sorting is byte order. The scraper has
 * emitted two spellings — `YYYY-MM-DD HH:MM` and a full ISO string — and a
 * space sorts before `T`, which put a 17:00 lot ahead of a 02:00 one on the
 * same day. Normalize on import so the column holds one form.
 */
const auctionDate = (v) => {
  const s = str(v);
  if (!s) return null;
  const short = s.match(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})$/);
  return short ? `${short[1]}T${short[2]}:00+00:00` : s;
};
const dt = (v) => {
  const s = str(v);
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
};
const json = (v) => {
  const s = str(v);
  if (!s) return undefined;
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
};

/**
 * Parse a scraped odometer string into an integer mile count.
 *
 * Copart embeds qualifiers in the same field, e.g. "0 (NOT ACTUAL)",
 * "1 mi (EXEMPT)", "48213 mi". Stored as text, Postgres sorts these
 * lexicographically -- "999" > "99946" -- so mileage filters and sorts were
 * wrong. Keep the original string and add this numeric projection alongside.
 *
 * Anything above 10,000,000 is treated as garbage (a VIN or similar leaking
 * into the column) and dropped rather than poisoning range filters.
 */
const odometerMiles = (v) => {
  const s = str(v);
  if (!s) return null;
  const m = s.match(/\d[\d,]*/);
  if (!m) return null;
  const n = Number(m[0].replace(/,/g, ""));
  if (!Number.isFinite(n) || n < 0 || n > 10_000_000) return null;
  return Math.round(n);
};

async function main() {
  console.log(`source: ${SRC}`);

  const hasSales = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='sales'")
    .get();
  if (!hasSales) {
    console.log("sqlite tables not initialized yet; skipping this sync tick.");
    return;
  }

  // --- sales ---
  const sales = sqlite.prepare("SELECT * FROM sales").all();
  console.log(`sales: ${sales.length}`);
  for (let i = 0; i < sales.length; i += BATCH) {
    const chunk = sales.slice(i, i + BATCH);
    await prisma.$transaction(
      chunk.map((r) =>
        prisma.sale.upsert({
          where: { id: String(r.sale_id) },
          create: {
            id: String(r.sale_id),
            saleDate: str(r.sale_date),
            yardNumber: str(r.yard_number),
            yardName: str(r.yard_name),
            state: str(r.state),
            saleStatus: str(r.sale_status),
            inventoryCount: num(r.inventory_count),
            scrapedAt: dt(r.scraped_at),
          },
          update: {
            saleDate: str(r.sale_date),
            yardNumber: str(r.yard_number),
            yardName: str(r.yard_name),
            state: str(r.state),
            saleStatus: str(r.sale_status),
            inventoryCount: num(r.inventory_count),
            scrapedAt: dt(r.scraped_at),
          },
        })
      )
    );
    process.stdout.write(`\rsales ${Math.min(i + BATCH, sales.length)}/${sales.length}`);
  }
  process.stdout.write("\n");

  // --- lots (streamed cursor so memory stays flat) ---
  const total = (
    SINCE
      ? sqlite.prepare("SELECT COUNT(*) c FROM lots WHERE scraped_at >= ?").get(SINCE)
      : sqlite.prepare("SELECT COUNT(*) c FROM lots").get()
  ).c;
  console.log(`lots: ${total}${SINCE ? ` (since ${SINCE})` : ""}`);

  // Some lots carry a sale_id with no matching row in `sales`. Null those
  // rather than fabricate sale records, so the FK stays honest.
  const knownSales = new Set(sales.map((r) => String(r.sale_id)));
  let orphaned = 0;
  const saleIdFor = (v) => {
    const s = str(v);
    if (s === null) return null;
    if (!knownSales.has(s)) {
      orphaned += 1;
      return null;
    }
    return s;
  };

  const stmt = SINCE
    ? sqlite.prepare("SELECT * FROM lots WHERE scraped_at >= ?")
    : sqlite.prepare("SELECT * FROM lots");
  let done = 0;
  let pricePoints = 0;
  let batch = [];

  const flush = async () => {
    if (!batch.length) return;
    const rows = batch;
    batch = [];

    // Bid history needs the *previous* value, which the upsert overwrites.
    // One query for the batch, so this stays O(1) round trips, not O(lots).
    const ids = rows.map((r) => String(r.lot_number));
    const priorRows = await prisma.lot.findMany({
      where: { lotNumber: { in: ids } },
      select: { lotNumber: true, currentBid: true },
    });
    const prior = new Map(priorRows.map((l) => [l.lotNumber, l.currentBid]));
    // One transaction per batch: atomic and fast.
    await prisma.$transaction(
      rows.map((r) => {
        const data = {
          saleId: saleIdFor(r.sale_id),
          auctionDate: auctionDate(r.auction_date),
          yard: str(r.yard),
          yardName: str(r.yard_name),
          yardState: str(r.yard_state),
          titleType: str(r.title_type),
          titleState: str(r.title_state),
          damage: str(r.damage),
          secondaryDamage: str(r.secondary_damage),
          condition: str(r.condition),
          odometer: str(r.odometer),
          odometerMiles: odometerMiles(r.odometer),
          year: str(r.year),
          make: str(r.make),
          model: str(r.model),
          trim: str(r.trim),
          bodyStyle: str(r.body_style),
          engine: str(r.engine),
          drive: str(r.drive),
          transmission: str(r.transmission),
          fuel: str(r.fuel),
          color: str(r.color),
          exteriorColor: str(r.exterior_color),
          interiorColor: str(r.interior_color),
          keysPresent: str(r.keys_present),
          currentBid: num(r.current_bid),
          buyNow: num(r.buy_now),
          retailValue: num(r.retail_value),
          minBid: num(r.min_bid),
          specialBid: num(r.special_bid),
          bidStatus: str(r.bid_status),
          saleStatus: str(r.sale_status),
          ...(() => {
            const ex = json(r.extra);
            const curBid = num(r.current_bid);
            const isSold =
              Boolean(ex && typeof ex === "object" && ex.lot_sold === true) ||
              /sold/i.test(String(r.sale_status ?? ""));
            if (isSold && curBid !== null && curBid > 0) {
              return { soldPrice: curBid, soldAt: dt(r.scraped_at) ?? new Date() };
            }
            return {};
          })(),
          imageCount: num(r.image_count),
          images: json(r.images),
          vin: str(r.vin),
          lotUrl: str(r.lot_url),
          vehicleType: str(r.vehicle_type),
          slug: str(r.slug),
          seller: str(r.seller),
          cylinders: str(r.cylinders),
          lotDescription: str(r.lot_description),
          detailEnriched: num(r.detail_enriched) ?? 0,
          extra: json(r.extra),
          scrapedAt: dt(r.scraped_at),
        };
        return prisma.lot.upsert({
          where: { lotNumber: String(r.lot_number) },
          create: { lotNumber: String(r.lot_number), ...data },
          update: data,
        });
      })
    );
    // Append a price point only when the bid actually moved, so the timeline
    // records changes rather than one row per import run.
    const priceRows = [];
    for (const r of rows) {
      const lotNumber = String(r.lot_number);
      const bid = num(r.current_bid);
      if (bid === null) continue;
      const before = prior.get(lotNumber);
      if (before === undefined || before === null || before !== bid) {
        priceRows.push({
          lotNumber,
          currentBid: bid,
          buyNow: num(r.buy_now),
          source: "scrape",
        });
      }
    }
    if (priceRows.length) {
      await prisma.lotPrice.createMany({ data: priceRows });
    }
    pricePoints += priceRows.length;

    done += rows.length;
    if (done % (BATCH * 10) === 0 || done === total) {
      process.stdout.write(`\rlots ${done}/${total}`);
    }
  };

  for (const row of (SINCE ? stmt.iterate(SINCE) : stmt.iterate())) {
    batch.push(row);
    if (batch.length >= BATCH) await flush();
  }
  await flush();
  process.stdout.write("\n");

  console.log(
    `lots with unresolved sale_id (set to null): ${orphaned}`
  );
  console.log(`bid history points recorded: ${pricePoints}`);

  // --- bids ---
  // Two filters matter here. `--since` keeps a targeted sync cheap instead of
  // re-importing all history, and any bid whose lot is not in Postgres must be
  // skipped: Bid has a foreign key to Lot, and one orphan aborted the whole
  // import (P2003), which is how a successful enrichment run could report zero
  // lots written.
  const bids = sqlite.prepare("SELECT COUNT(*) c FROM bids").get().c;
  if (bids > 0) {
    console.log(`bids: ${bids}`);
    let bdone = 0;
    let bskipped = 0;
    let bb = [];
    const flushBids = async () => {
      if (!bb.length) return;
      const rows = bb;
      bb = [];
      // Resolve the parent lots in one query and drop bids that point at a lot
      // Postgres does not have yet. createMany would otherwise fail the entire
      // batch on a single orphan (P2003) and abort the whole import.
      const wanted = [...new Set(rows.map((r) => r.lotNumber))];
      const known = new Set(
        (
          await prisma.lot.findMany({
            where: { lotNumber: { in: wanted } },
            select: { lotNumber: true },
          })
        ).map((l) => l.lotNumber)
      );
      const safe = rows.filter((r) => known.has(r.lotNumber));
      bskipped += rows.length - safe.length;
      if (!safe.length) return;
      await prisma.bid.createMany({ data: safe, skipDuplicates: true });
      bdone += safe.length;
    };
    for (const r of sqlite
      .prepare(SINCE ? "SELECT * FROM bids WHERE ts >= ?" : "SELECT * FROM bids")
      .iterate(...(SINCE ? [SINCE] : []))) {
      const ts = dt(r.ts);
      const amount = num(r.amount);
      if (!ts || amount === null) continue;
      bb.push({
        lotNumber: String(r.lot_number),
        ts,
        amount,
        bidderType: str(r.bidder_type),
        raw: str(r.raw),
      });
      if (bb.length >= BATCH) await flushBids();
    }
    await flushBids();
    console.log(`bids imported: ${bdone}${bskipped ? ` (skipped ${bskipped} for missing lots)` : ""}`);
  }

  const [l, s] = await Promise.all([
    prisma.lot.count(),
    prisma.sale.count(),
  ]);
  console.log(`\nverified in postgres: lots=${l} sales=${s}`);
}

main()
  .catch((e) => {
    console.error("\nimport failed:", e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    sqlite.close();
    for (const suffix of ["", "-wal", "-shm"]) {
      try {
        rmSync(`${LOCAL}${suffix}`, { force: true });
      } catch {
        /* best-effort cleanup */
      }
    }
  });
