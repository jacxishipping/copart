import "server-only";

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

export async function pingMeilisearch(): Promise<{
  engine: "meilisearch" | "postgres-trgm";
  configured: boolean;
  ok: boolean;
  latencyMs?: number;
}> {
  const cfg = getMeilisearchConfig();
  if (!cfg) {
    return { engine: "postgres-trgm", configured: false, ok: true };
  }
  const t0 = Date.now();
  try {
    const res = await fetch(`${cfg.url}/health`, {
      headers: authHeaders(cfg),
      signal: AbortSignal.timeout(3000),
    });
    return {
      engine: "meilisearch",
      configured: true,
      ok: res.ok,
      latencyMs: Date.now() - t0,
    };
  } catch {
    return {
      engine: "meilisearch",
      configured: true,
      ok: false,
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
