import { prisma } from "@/lib/db";
import { cacheGetOrSet } from "@/lib/redis";
import { corsPreflight, withApiV1 } from "@/lib/api-v1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return corsPreflight();
}

export function GET(req: Request) {
  return withApiV1(req, { scope: "read" }, async () => {
    const { value: data, hit } = await cacheGetOrSet("v1:stats", 60, async () => {
      const [
        lots,
        sales,
        enriched,
        withImages,
        agg,
        yardsList,
        topMakeRows,
        topStateRows,
      ] = await Promise.all([
        prisma.lot.count(),
        prisma.sale.count(),
        prisma.lot.count({ where: { detailEnriched: 1 } }),
        prisma.lot.count({ where: { imageCount: { gt: 0 } } }),
        prisma.lot.aggregate({
          _sum: { currentBid: true },
          _avg: { currentBid: true },
          _max: { scrapedAt: true },
        }),
        prisma.lot.findMany({
          where: { yard: { not: null } },
          distinct: ["yard"],
          select: { yard: true },
        }),
        prisma.lot.groupBy({
          by: ["make"],
          where: { make: { not: null } },
          _count: { _all: true },
          orderBy: { _count: { make: "desc" } },
          take: 10,
        }),
        prisma.lot.groupBy({
          by: ["yardState"],
          where: { yardState: { not: null } },
          _count: { _all: true },
          orderBy: { _count: { yardState: "desc" } },
          take: 10,
        }),
      ]);

      const denom = lots || 1;
      return {
        lots,
        sales,
        yards: yardsList.length,
        enriched,
        withImages,
        sumCurrentBid: agg._sum.currentBid ?? 0,
        avgCurrentBid:
          agg._avg.currentBid !== null
            ? Math.round(agg._avg.currentBid * 100) / 100
            : null,
        lastScraped: agg._max.scrapedAt,
        coverage: {
          imagesPct: +(100 * (withImages / denom)).toFixed(1),
          enrichedPct: +(100 * (enriched / denom)).toFixed(1),
        },
        topMakes: topMakeRows
          .filter((r) => r.make)
          .map((r) => ({ make: r.make as string, count: r._count._all })),
        topStates: topStateRows
          .filter((r) => r.yardState)
          .map((r) => ({ state: r.yardState as string, count: r._count._all })),
      };
    });

    return {
      data,
      headers: {
        "X-Cache": hit ? "HIT" : "MISS",
        "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300",
      },
    };
  });
}
