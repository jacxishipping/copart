import "server-only";
import {
  getMeiliStats,
  syncLotsToMeilisearch as syncLotsToMeilisearchRaw,
} from "../../shared/meilisearch.mjs";

export function syncLotsToMeilisearch(
  prisma: unknown,
  opts?: { since?: string | null; batchSize?: number }
): Promise<{ configured: boolean; index?: string; indexed: number; batches: number }> {
  return syncLotsToMeilisearchRaw(prisma, opts as never);
}

export type MeiliConfig = {
  url: string;
  apiKey: string | null;
  index: string;
};

export function getMeilisearchConfig(): MeiliConfig | null {
  const url = (process.env.MEILISEARCH_URL ?? "").trim().replace(/\/+$/, "");
  if (!url) return null;
  const apiKey = (process.env.MEILISEARCH_API_KEY ?? "").trim() || null;
  const index = (process.env.MEILISEARCH_INDEX ?? "copart_lots").trim() || "copart_lots";
  return { url, apiKey, index };
}

export function isMeilisearchConfigured(): boolean {
  return getMeilisearchConfig() !== null;
}

function authHeaders(cfg: MeiliConfig): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json" };
  if (cfg.apiKey) h["Authorization"] = `Bearer ${cfg.apiKey}`;
  return h;
}

function escFilterValue(v: string): string {
  return v.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/**
 * Translate common `/api/v1/lots` query params into Meilisearch filter expressions.
 * Returns null if the query uses Postgres-only filters (like `saleId` or regex `runs`)
 * so callers seamlessly fall back to Postgres.
 */
export function buildMeiliFilters(q: URLSearchParams): string[] | null {
  for (const unsupported of ["saleId", "runs", "hasImages", "auctionFrom", "auctionTo", "vin"]) {
    if (q.get(unsupported)) return null;
  }
  const filters: string[] = [];
  const strMap: Array<[string, string]> = [
    ["source", "source"],
    ["make", "make"],
    ["model", "model"],
    ["state", "yardState"],
    ["yard", "yard"],
    ["damage", "damage"],
    ["titleType", "titleType"],
  ];
  for (const [param, attr] of strMap) {
    const val = (q.get(param) ?? "").trim();
    if (val) filters.push(`${attr} = "${escFilterValue(val)}"`);
  }
  const numBounds: Array<[string, string, ">=" | "<="]> = [
    ["yearMin", "year", ">="],
    ["yearMax", "year", "<="],
    ["bidMin", "currentBid", ">="],
    ["bidMax", "currentBid", "<="],
    ["retailMin", "retailValue", ">="],
    ["retailMax", "retailValue", "<="],
    ["odoMax", "odometerMiles", "<="],
  ];
  for (const [param, attr, op] of numBounds) {
    const raw = q.get(param);
    if (raw !== null && raw.trim() !== "") {
      const n = Number(raw);
      if (Number.isFinite(n)) filters.push(`${attr} ${op} ${n}`);
    }
  }
  if (q.get("hasBuyNow") === "1" || q.get("hasBuyNow") === "true") {
    filters.push("buyNow > 0");
  }
  if (q.get("hasKeys") === "1" || q.get("hasKeys") === "true") {
    filters.push('keysPresent = "YES"');
  }
  if (q.get("enriched") === "1" || q.get("enriched") === "true") {
    filters.push("detailEnriched = true");
  }
  return filters;
}

export function buildMeiliSort(sort: string, dir: string): string[] | undefined {
  const direction = dir === "asc" ? "asc" : "desc";
  const map: Record<string, string> = {
    currentBid: "currentBid",
    buyNow: "buyNow",
    retailValue: "retailValue",
    year: "year",
    odometer: "odometerMiles",
    scrapedAt: "scrapedAtMs",
  };
  const attr = map[sort];
  return attr ? [`${attr}:${direction}`] : undefined;
}

export async function pingMeilisearch(): Promise<{
  engine: "meilisearch" | "postgres-trgm";
  configured: boolean;
  ok: boolean;
  index?: string;
  documents?: number;
  isIndexing?: boolean;
  latencyMs?: number;
}> {
  const cfg = getMeilisearchConfig();
  if (!cfg) {
    return { engine: "postgres-trgm", configured: false, ok: true };
  }
  const t0 = Date.now();
  try {
    const [healthRes, stats] = await Promise.all([
      fetch(`${cfg.url}/health`, {
        headers: authHeaders(cfg),
        signal: AbortSignal.timeout(3000),
      }),
      getMeiliStats(cfg),
    ]);
    return {
      engine: "meilisearch",
      configured: true,
      ok: healthRes.ok,
      index: cfg.index,
      documents: stats?.numberOfDocuments ?? 0,
      isIndexing: stats?.isIndexing ?? false,
      latencyMs: Date.now() - t0,
    };
  } catch {
    return {
      engine: "meilisearch",
      configured: true,
      ok: false,
      index: cfg.index,
      latencyMs: Date.now() - t0,
    };
  }
}

export type MeiliSearchResult = {
  lotNumbers: string[];
  estimatedTotalHits: number;
  processingTimeMs: number;
};

export async function searchLotsMeilisearch(
  q: string,
  opts: {
    limit?: number;
    offset?: number;
    filter?: string[];
    sort?: string[];
  } = {}
): Promise<MeiliSearchResult | null> {
  const cfg = getMeilisearchConfig();
  if (!cfg) return null;
  try {
    const res = await fetch(`${cfg.url}/indexes/${encodeURIComponent(cfg.index)}/search`, {
      method: "POST",
      headers: authHeaders(cfg),
      body: JSON.stringify({
        q,
        limit: opts.limit ?? 50,
        offset: opts.offset ?? 0,
        attributesToRetrieve: ["lotNumber"],
        ...(opts.filter?.length ? { filter: opts.filter } : {}),
        ...(opts.sort?.length ? { sort: opts.sort } : {}),
      }),
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      hits?: Array<{ lotNumber?: string }>;
      estimatedTotalHits?: number;
      processingTimeMs?: number;
    };
    const lotNumbers = (data.hits ?? [])
      .map((h) => h.lotNumber)
      .filter((v): v is string => typeof v === "string" && v.length > 0);
    return {
      lotNumbers,
      estimatedTotalHits: data.estimatedTotalHits ?? lotNumbers.length,
      processingTimeMs: data.processingTimeMs ?? 0,
    };
  } catch {
    return null;
  }
}

export async function indexLotsMeilisearch(
  docs: Array<Record<string, unknown>>
): Promise<boolean> {
  const cfg = getMeilisearchConfig();
  if (!cfg || !docs.length) return false;
  try {
    const res = await fetch(
      `${cfg.url}/indexes/${encodeURIComponent(cfg.index)}/documents?primaryKey=lotNumber`,
      {
        method: "POST",
        headers: authHeaders(cfg),
        body: JSON.stringify(docs),
        signal: AbortSignal.timeout(10_000),
      }
    );
    return res.ok;
  } catch {
    return false;
  }
}
