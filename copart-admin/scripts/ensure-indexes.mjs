#!/usr/bin/env node
/**
 * Idempotently creates PostgreSQL pg_trgm extension and GIN trigram indexes
 * on Lot text columns so ILIKE / full-text search stays fast across 100k–500k+ lots.
 * Non-fatal if the database role lacks CREATE EXTENSION privilege.
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  try {
    await prisma.$executeRawUnsafe(`CREATE EXTENSION IF NOT EXISTS pg_trgm;`);
    await prisma.$executeRawUnsafe(`
      CREATE INDEX IF NOT EXISTS idx_lot_search_trgm
      ON "Lot"
      USING gin (
        (
          coalesce("make", '') || ' ' ||
          coalesce("model", '') || ' ' ||
          coalesce("trim", '') || ' ' ||
          coalesce("lotDescription", '') || ' ' ||
          coalesce("vin", '')
        ) gin_trgm_ops
      );
    `);
    await prisma.$executeRawUnsafe(`
      CREATE INDEX IF NOT EXISTS idx_lot_make_trgm
      ON "Lot" USING gin ("make" gin_trgm_ops);
    `);
    await prisma.$executeRawUnsafe(`
      CREATE INDEX IF NOT EXISTS idx_lot_model_trgm
      ON "Lot" USING gin ("model" gin_trgm_ops);
    `);
    console.log("[ensure-indexes] pg_trgm GIN search indexes verified.");
  } catch (e) {
    console.warn(
      "[ensure-indexes] skipped pg_trgm indexes:",
      e instanceof Error ? e.message : String(e)
    );
  } finally {
    await prisma.$disconnect();
  }
}

main();
