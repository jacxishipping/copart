#!/usr/bin/env node
/**
 * Sync Postgres lots to Meilisearch on demand:
 *   node scripts/sync-meilisearch.mjs [--since 2026-01-01T00:00:00Z]
 */
import { PrismaClient } from "@prisma/client";
import { syncLotsToMeilisearch } from "../shared/meilisearch.mjs";

const prisma = new PrismaClient();
const sinceIdx = process.argv.indexOf("--since");
const since = sinceIdx >= 0 ? process.argv[sinceIdx + 1] : null;

async function main() {
  const t0 = Date.now();
  const res = await syncLotsToMeilisearch(prisma, {
    since,
    batchSize: 2000,
    onProgress: ({ indexed, batches }) => {
      if (batches % 5 === 0) {
        console.log(`[sync-meilisearch] uploaded ${indexed} lots (${batches} batches)`);
      }
    },
  });
  console.log(
    `[sync-meilisearch] done in ${((Date.now() - t0) / 1000).toFixed(1)}s:`,
    JSON.stringify(res)
  );
}

main()
  .catch((e) => {
    console.error("[sync-meilisearch] failed:", e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
