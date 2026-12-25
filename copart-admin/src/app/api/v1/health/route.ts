import { prisma } from "@/lib/db";
import { pingRedis } from "@/lib/redis";
import { pingMeilisearch } from "@/lib/search-engine";
import { isR2Configured } from "@/lib/storage-r2";
import { withApiV1, corsPreflight, ApiV1Error } from "@/lib/api-v1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return corsPreflight();
}

export function GET(req: Request) {
  return withApiV1(req, { scope: null }, async () => {
    try {
      const [lots, sales, agg, hb, redis, searchEngine] = await Promise.all([
        prisma.lot.count(),
        prisma.sale.count(),
        prisma.lot.aggregate({ _max: { scrapedAt: true } }),
        prisma.workerHeartbeat.findUnique({ where: { id: "default" } }).catch(() => null),
        pingRedis(),
        pingMeilisearch(),
      ]);
      const workerOnline =
        Boolean(hb) && Date.now() - hb!.lastSeenAt.getTime() < 60_000;
      return {
        data: {
          status: "ok",
          version: "1.0.0",
          db: "connected",
          catalog: {
            lots,
            sales,
            lastScraped: agg._max.scrapedAt,
          },
          worker: hb
            ? {
                online: workerOnline,
                status: workerOnline ? hb.status : "offline",
                currentJobName: workerOnline ? hb.currentJobName : null,
                currentRunId: workerOnline ? hb.currentRunId : null,
                hostname: hb.hostname,
                lastSeenAt: hb.lastSeenAt,
              }
            : { online: false, status: "offline", lastSeenAt: null },
          redis,
          searchEngine,
          storage: { r2Configured: isR2Configured() },
          time: new Date().toISOString(),
        },
      };
    } catch {
      throw new ApiV1Error(503, "DB_UNAVAILABLE", "Database connection failed.");
    }
  });
}
