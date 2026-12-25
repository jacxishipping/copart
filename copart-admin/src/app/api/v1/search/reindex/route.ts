import { prisma } from "@/lib/db";
import { ApiV1Error, corsPreflight, withApiV1 } from "@/lib/api-v1";
import { getMeilisearchConfig, syncLotsToMeilisearch } from "@/lib/search-engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return corsPreflight();
}

/**
 * POST /api/v1/search/reindex
 * Triggers a background sync of Postgres lots into Meilisearch.
 * Optional JSON body: { since?: ISOString } for incremental reindex.
 */
export function POST(req: Request) {
  return withApiV1(req, { scope: "jobs" }, async () => {
    const cfg = getMeilisearchConfig();
    if (!cfg) {
      throw new ApiV1Error(
        503,
        "MEILISEARCH_NOT_CONFIGURED",
        "Meilisearch is not configured. Set MEILISEARCH_URL, MEILISEARCH_API_KEY, and MEILISEARCH_INDEX."
      );
    }

    let since: string | null = null;
    const raw = await req.text().catch(() => "");
    if (raw.trim()) {
      try {
        const parsed = JSON.parse(raw) as { since?: unknown };
        if (typeof parsed.since === "string" && parsed.since.trim()) {
          since = parsed.since.trim();
        }
      } catch {
        throw new ApiV1Error(400, "INVALID_JSON", "Body must be valid JSON.");
      }
    }

    // Fire-and-forget background reindex so the HTTP request responds immediately.
    void syncLotsToMeilisearch(prisma, { since, batchSize: 2000 }).catch((e: unknown) => {
      console.error("[api/v1/search/reindex] failed:", e);
    });

    return {
      status: 202,
      data: {
        queued: true,
        index: cfg.index,
        mode: since ? "incremental" : "full",
        since,
      },
    };
  });
}
