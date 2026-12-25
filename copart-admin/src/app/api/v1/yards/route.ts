import { prisma } from "@/lib/db";
import { cacheGetOrSet } from "@/lib/redis";
import { corsPreflight, withApiV1 } from "@/lib/api-v1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return corsPreflight();
}

export function GET(req: Request) {
  return withApiV1(req, { scope: "read" }, async ({ url }) => {
    const q = url.searchParams;
    const stateFilter = (q.get("state") ?? "").trim().toUpperCase();
    const search = (q.get("q") ?? "").trim().toLowerCase();

    const loadAllYards = async () => {
      const [lotGroups, saleGroups] = await Promise.all([
        prisma.lot.groupBy({
          by: ["yard", "yardName", "yardState"],
          where: { yard: { not: null } },
          _count: { _all: true },
          _avg: { currentBid: true },
        }),
        prisma.sale.groupBy({
          by: ["yardNumber"],
          where: { yardNumber: { not: null } },
          _count: { _all: true },
        }),
      ]);

      const salesByYard = new Map<string, number>();
      for (const s of saleGroups) {
        if (s.yardNumber) salesByYard.set(s.yardNumber, s._count._all);
      }

      const merged = new Map<
        string,
        {
          yard: string;
          yardName: string | null;
          yardState: string | null;
          lotCount: number;
          salesCount: number;
          bidSumWeighted: number;
          bidCount: number;
        }
      >();

      for (const g of lotGroups) {
        const yard = (g.yard ?? "").trim();
        if (!yard) continue;
        const cur = merged.get(yard);
        const avg = g._avg.currentBid ?? 0;
        const cnt = g._count._all;
        if (!cur) {
          merged.set(yard, {
            yard,
            yardName: g.yardName ?? null,
            yardState: g.yardState ?? null,
            lotCount: cnt,
            salesCount: salesByYard.get(yard) ?? 0,
            bidSumWeighted: avg * cnt,
            bidCount: g._avg.currentBid !== null ? cnt : 0,
          });
        } else {
          cur.lotCount += cnt;
          if (!cur.yardName && g.yardName) cur.yardName = g.yardName;
          if (!cur.yardState && g.yardState) cur.yardState = g.yardState;
          if (g._avg.currentBid !== null) {
            cur.bidSumWeighted += avg * cnt;
            cur.bidCount += cnt;
          }
        }
      }

      return [...merged.values()]
        .map((y) => ({
          yard: y.yard,
          yardName: y.yardName,
          yardState: y.yardState,
          lotCount: y.lotCount,
          salesCount: y.salesCount,
          avgCurrentBid:
            y.bidCount > 0 ? Math.round((y.bidSumWeighted / y.bidCount) * 100) / 100 : null,
        }))
        .sort((a, b) => b.lotCount - a.lotCount);
    };

    const { value: allYards, hit } = await cacheGetOrSet("v1:yards", 60, loadAllYards);
    let yards = allYards;

    if (stateFilter) {
      yards = yards.filter((y) => (y.yardState ?? "").toUpperCase() === stateFilter);
    }

    if (search) {
      yards = yards.filter(
        (y) =>
          y.yard.toLowerCase().includes(search) ||
          (y.yardName ?? "").toLowerCase().includes(search) ||
          (y.yardState ?? "").toLowerCase().includes(search)
      );
    }

    return {
      data: yards,
      meta: { total: yards.length, cached: hit },
      headers: {
        "X-Cache": hit ? "HIT" : "MISS",
        "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300",
      },
    };
  });
}
