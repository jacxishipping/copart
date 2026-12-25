/**
 * Shared Meilisearch indexing & settings sync module.
 * Plain ESM so both Next.js (`src/`) and the Docker worker (`worker/index.mjs`)
 * can sync Postgres lots to Meilisearch without extra dependencies.
 */

export function getMeiliConfig() {
  const url = (process.env.MEILISEARCH_URL ?? "").trim().replace(/\/+$/, "");
  if (!url) return null;
  const apiKey = (process.env.MEILISEARCH_API_KEY ?? "").trim() || null;
  const index = (process.env.MEILISEARCH_INDEX ?? "copart_lots").trim() || "copart_lots";
  return { url, apiKey, index };
}

function headers(cfg) {
  const h = { "Content-Type": "application/json" };
  if (cfg.apiKey) h["Authorization"] = `Bearer ${cfg.apiKey}`;
  return h;
}

export async function getMeiliStats(cfg = getMeiliConfig()) {
  if (!cfg) return null;
  try {
    const res = await fetch(
      `${cfg.url}/indexes/${encodeURIComponent(cfg.index)}/stats`,
      { headers: headers(cfg), signal: AbortSignal.timeout(4000) }
    );
    if (res.status === 404) {
      return { exists: false, numberOfDocuments: 0, isIndexing: false };
    }
    if (!res.ok) return null;
    const data = await res.json();
    return {
      exists: true,
      numberOfDocuments: Number(data.numberOfDocuments ?? 0),
      isIndexing: Boolean(data.isIndexing),
    };
  } catch {
    return null;
  }
}

export async function ensureMeiliIndexSettings(cfg = getMeiliConfig()) {
  if (!cfg) return false;
  // Create index idempotently (Meilisearch queues a task or no-ops if it exists).
  await fetch(`${cfg.url}/indexes`, {
    method: "POST",
    headers: headers(cfg),
    body: JSON.stringify({ uid: cfg.index, primaryKey: "lotNumber" }),
    signal: AbortSignal.timeout(8000),
  }).catch(() => {});

  const res = await fetch(
    `${cfg.url}/indexes/${encodeURIComponent(cfg.index)}/settings`,
    {
      method: "PATCH",
      headers: headers(cfg),
      body: JSON.stringify({
        searchableAttributes: [
          "make",
          "model",
          "trim",
          "lotDescription",
          "vin",
          "lotNumber",
          "yardName",
          "yardState",
          "damage",
          "color",
          "bodyStyle",
        ],
        filterableAttributes: [
          "source",
          "make",
          "model",
          "year",
          "yardState",
          "yard",
          "damage",
          "titleType",
          "condition",
          "keysPresent",
          "currentBid",
          "buyNow",
          "retailValue",
          "odometerMiles",
          "detailEnriched",
        ],
        sortableAttributes: [
          "currentBid",
          "buyNow",
          "retailValue",
          "year",
          "odometerMiles",
          "scrapedAtMs",
        ],
      }),
      signal: AbortSignal.timeout(10_000),
    }
  );
  return res.ok;
}

const MEILI_LOT_SELECT = {
  lotNumber: true,
  source: true,
  year: true,
  make: true,
  model: true,
  trim: true,
  bodyStyle: true,
  lotDescription: true,
  damage: true,
  condition: true,
  keysPresent: true,
  color: true,
  titleType: true,
  yard: true,
  yardName: true,
  yardState: true,
  vin: true,
  currentBid: true,
  buyNow: true,
  retailValue: true,
  odometerMiles: true,
  detailEnriched: true,
  scrapedAt: true,
};

export function lotRowToMeiliDoc(row) {
  return {
    lotNumber: row.lotNumber,
    source: row.source || "copart",
    year: row.year ?? null,
    make: row.make ?? null,
    model: row.model ?? null,
    trim: row.trim ?? null,
    bodyStyle: row.bodyStyle ?? null,
    lotDescription: row.lotDescription ?? null,
    damage: row.damage ?? null,
    condition: row.condition ?? null,
    keysPresent: row.keysPresent ?? null,
    color: row.color ?? null,
    titleType: row.titleType ?? null,
    yard: row.yard ?? null,
    yardName: row.yardName ?? null,
    yardState: row.yardState ?? null,
    vin: row.vin ?? null,
    currentBid: row.currentBid ?? null,
    buyNow: row.buyNow ?? null,
    retailValue: row.retailValue ?? null,
    odometerMiles: row.odometerMiles ?? null,
    detailEnriched: Boolean(row.detailEnriched),
    scrapedAtMs: row.scrapedAt ? new Date(row.scrapedAt).getTime() : 0,
  };
}

/**
 * Stream lots from Postgres in keyset cursor batches and upload to Meilisearch.
 */
export async function syncLotsToMeilisearch(
  prisma,
  { since = null, batchSize = 2000, onProgress = null } = {}
) {
  const cfg = getMeiliConfig();
  if (!cfg) return { configured: false, indexed: 0, batches: 0 };

  await ensureMeiliIndexSettings(cfg);

  const where = since ? { scrapedAt: { gte: new Date(since) } } : undefined;
  let cursorLot = null;
  let indexed = 0;
  let batches = 0;

  while (true) {
    const rows = await prisma.lot.findMany({
      where,
      orderBy: { lotNumber: "asc" },
      take: batchSize,
      ...(cursorLot ? { cursor: { lotNumber: cursorLot }, skip: 1 } : {}),
      select: MEILI_LOT_SELECT,
    });
    if (rows.length === 0) break;

    const docs = rows.map(lotRowToMeiliDoc);
    const res = await fetch(
      `${cfg.url}/indexes/${encodeURIComponent(cfg.index)}/documents?primaryKey=lotNumber`,
      {
        method: "POST",
        headers: headers(cfg),
        body: JSON.stringify(docs),
        signal: AbortSignal.timeout(30_000),
      }
    );
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      throw new Error(`Meilisearch upload failed HTTP ${res.status}: ${txt.slice(0, 200)}`);
    }

    indexed += docs.length;
    batches++;
    cursorLot = rows[rows.length - 1].lotNumber;
    if (onProgress) onProgress({ indexed, batches });
    if (rows.length < batchSize) break;
  }

  return { configured: true, index: cfg.index, indexed, batches };
}

/**
 * Called on worker startup: configures Meilisearch index settings and
 * backfills all Postgres lots if the index is currently empty.
 */
export async function backfillMeiliIfEmpty(prisma, log = console.log) {
  const cfg = getMeiliConfig();
  if (!cfg) return;
  try {
    const stats = await getMeiliStats(cfg);
    if (!stats) {
      log(`[meilisearch] unable to reach ${cfg.url} (index=${cfg.index})`);
      return;
    }
    await ensureMeiliIndexSettings(cfg);
    if (stats.numberOfDocuments > 0 || stats.isIndexing) {
      log(
        `[meilisearch] index "${cfg.index}" ready (${stats.numberOfDocuments} docs, indexing=${stats.isIndexing})`
      );
      return;
    }
    const totalLots = await prisma.lot.count();
    if (totalLots === 0) return;
    log(`[meilisearch] index "${cfg.index}" is empty — backfilling ${totalLots} lots...`);
    const res = await syncLotsToMeilisearch(prisma, {
      batchSize: 2000,
      onProgress: ({ indexed, batches }) => {
        if (batches % 10 === 0) {
          log(`[meilisearch] backfill progress: ${indexed}/${totalLots} lots uploaded`);
        }
      },
    });
    log(`[meilisearch] backfill complete: ${res.indexed} lots queued in ${res.batches} batches.`);
  } catch (e) {
    log(`[meilisearch] backfill error: ${e instanceof Error ? e.message : String(e)}`);
  }
}
