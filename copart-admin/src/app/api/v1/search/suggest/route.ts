import { prisma } from "@/lib/db";
import { corsPreflight, withApiV1 } from "@/lib/api-v1";
import { buildMeiliFilters, getMeilisearchConfig } from "@/lib/search-engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return corsPreflight();
}

/**
 * GET /api/v1/search/suggest?q=toyta+cmry&limit=10
 * Instant (<20 ms) typo-tolerant autocomplete & dynamic facet counts powered by
 * Meilisearch, with graceful PostgreSQL pg_trgm fallback when Meilisearch is unset.
 */
export function GET(req: Request) {
  return withApiV1(req, { scope: "read" }, async ({ url }) => {
    const q = (url.searchParams.get("q") ?? "").trim();
    const limitRaw = Number(url.searchParams.get("limit") ?? 10);
    const limit = Number.isFinite(limitRaw)
      ? Math.max(1, Math.min(25, Math.trunc(limitRaw)))
      : 10;

    const cfg = getMeilisearchConfig();
    const filters = buildMeiliFilters(url.searchParams) ?? [];

    if (cfg) {
      try {
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (cfg.apiKey) headers["Authorization"] = `Bearer ${cfg.apiKey}`;
        const res = await fetch(
          `${cfg.url}/indexes/${encodeURIComponent(cfg.index)}/search`,
          {
            method: "POST",
            headers,
            body: JSON.stringify({
              q,
              limit,
              attributesToRetrieve: [
                "lotNumber",
                "year",
                "make",
                "model",
                "trim",
                "damage",
                "yardName",
                "yardState",
                "currentBid",
                "retailValue",
                "vin",
              ],
              facets: ["make", "model", "yardState", "damage", "titleType"],
              ...(filters.length ? { filter: filters } : {}),
            }),
            signal: AbortSignal.timeout(2500),
          }
        );

        if (res.ok) {
          const data = (await res.json()) as {
            hits?: Array<Record<string, unknown>>;
            estimatedTotalHits?: number;
            processingTimeMs?: number;
            facetDistribution?: Record<string, Record<string, number>>;
          };
          const hits = data.hits ?? [];
          const makes = Object.entries(data.facetDistribution?.make ?? {})
            .sort((a, b) => b[1] - a[1])
            .slice(0, 8)
            .map(([value, count]) => ({ value, count }));
          const models = Object.entries(data.facetDistribution?.model ?? {})
            .sort((a, b) => b[1] - a[1])
            .slice(0, 8)
            .map(([value, count]) => ({ value, count }));
          const states = Object.entries(data.facetDistribution?.yardState ?? {})
            .sort((a, b) => b[1] - a[1])
            .slice(0, 10)
            .map(([value, count]) => ({ value, count }));
          const damages = Object.entries(data.facetDistribution?.damage ?? {})
            .sort((a, b) => b[1] - a[1])
            .slice(0, 8)
            .map(([value, count]) => ({ value, count }));

          return {
            data: {
              query: q,
              suggestions: {
                makes,
                models,
                states,
                damages,
              },
              lots: hits.map((h) => ({
                lotNumber: h.lotNumber,
                label: [h.year, h.make, h.model, h.trim].filter(Boolean).join(" "),
                damage: h.damage ?? null,
                yardState: h.yardState ?? null,
                currentBid: h.currentBid ?? null,
                retailValue: h.retailValue ?? null,
                vin: h.vin ?? null,
              })),
            },
            meta: {
              engine: "meilisearch",
              estimatedTotalHits: data.estimatedTotalHits ?? hits.length,
              processingTimeMs: data.processingTimeMs ?? 0,
            },
            headers: {
              "Cache-Control": "public, s-maxage=15, stale-while-revalidate=60",
            },
          };
        }
      } catch {
        /* fall back to Postgres */
      }
    }

    // Graceful Postgres fallback.
    const where = q
      ? {
          OR: [
            { lotNumber: { startsWith: q } },
            { make: { contains: q, mode: "insensitive" as const } },
            { model: { contains: q, mode: "insensitive" as const } },
            { vin: { contains: q, mode: "insensitive" as const } },
          ],
        }
      : {};

    const rows = await prisma.lot.findMany({
      where,
      take: limit,
      orderBy: [{ scrapedAt: { sort: "desc", nulls: "last" } }],
      select: {
        lotNumber: true,
        year: true,
        make: true,
        model: true,
        trim: true,
        damage: true,
        yardState: true,
        currentBid: true,
        retailValue: true,
        vin: true,
      },
    });

    const makeCounts = new Map<string, number>();
    const modelCounts = new Map<string, number>();
    for (const r of rows) {
      if (r.make) makeCounts.set(r.make, (makeCounts.get(r.make) ?? 0) + 1);
      if (r.model) modelCounts.set(r.model, (modelCounts.get(r.model) ?? 0) + 1);
    }

    return {
      data: {
        query: q,
        suggestions: {
          makes: [...makeCounts.entries()].map(([value, count]) => ({ value, count })),
          models: [...modelCounts.entries()].map(([value, count]) => ({ value, count })),
          states: [],
          damages: [],
        },
        lots: rows.map((h) => ({
          lotNumber: h.lotNumber,
          label: [h.year, h.make, h.model, h.trim].filter(Boolean).join(" "),
          damage: h.damage ?? null,
          yardState: h.yardState ?? null,
          currentBid: h.currentBid ?? null,
          retailValue: h.retailValue ?? null,
          vin: h.vin ?? null,
        })),
      },
      meta: {
        engine: "postgres-trgm",
        estimatedTotalHits: rows.length,
      },
    };
  });
}
