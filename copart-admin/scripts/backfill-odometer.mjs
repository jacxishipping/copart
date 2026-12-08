#!/usr/bin/env node
/**
 * Backfill Lot.odometerMiles from the existing text Lot.odometer column.
 *
 *   DATABASE_URL=postgres://... node scripts/backfill-odometer.mjs
 *
 * The importer now populates odometerMiles on every sync, but the 462k rows
 * already in Postgres predate that column. A full re-import takes ~9 minutes
 * and rewrites every column; this touches one column and is idempotent.
 *
 * Batches by primary key so it holds a short transaction at a time and can be
 * interrupted safely -- rows already set are skipped on the next run.
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const BATCH = 5000;

/** Mirrors odometerMiles() in import-sqlite.mjs -- keep the two in sync. */
function odometerMiles(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (!s) return null;
  const m = s.match(/\d[\d,]*/);
  if (!m) return null;
  const n = Number(m[0].replace(/,/g, ""));
  if (!Number.isFinite(n) || n < 0 || n > 10_000_000) return null;
  return Math.round(n);
}

let scanned = 0;
let updated = 0;
let lastKey = null;

for (;;) {
  const rows = await prisma.lot.findMany({
    where: {
      odometer: { not: null },
      odometerMiles: null,
      ...(lastKey ? { lotNumber: { gt: lastKey } } : {}),
    },
    orderBy: { lotNumber: "asc" },
    take: BATCH,
    select: { lotNumber: true, odometer: true },
  });
  if (!rows.length) break;

  const updates = rows
    .map((r) => ({ lotNumber: r.lotNumber, miles: odometerMiles(r.odometer) }))
    .filter((u) => u.miles !== null);

  if (updates.length) {
    await prisma.$transaction(
      updates.map((u) =>
        prisma.lot.update({
          where: { lotNumber: u.lotNumber },
          data: { odometerMiles: u.miles },
        })
      )
    );
    updated += updates.length;
  }

  scanned += rows.length;
  lastKey = rows[rows.length - 1].lotNumber;
  process.stdout.write(`\rscanned ${scanned}  updated ${updated}`);
}
process.stdout.write("\n");

const withMiles = await prisma.lot.count({ where: { odometerMiles: { not: null } } });
const total = await prisma.lot.count();
const unparsed = await prisma.lot.count({
  where: { odometer: { not: null }, odometerMiles: null },
});
console.log(`done: ${withMiles}/${total} lots have miles`);
console.log(`odometer values that could not be parsed: ${unparsed}`);

await prisma.$disconnect();
