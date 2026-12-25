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
    const search = (url.searchParams.get("q") ?? "").trim().toLowerCase();
    const { value: allMakes, hit } = await cacheGetOrSet("v1:makes", 60, async () => {
      const groups = await prisma.lot.groupBy({
        by: ["make"],
        where: { make: { not: null } },
        _count: { _all: true },
        _avg: { currentBid: true },
      });

      return groups
        .filter((g) => g.make !== null && g.make !== "")
        .map((g) => ({
          make: g.make as string,
          lotCount: g._count._all,
          avgCurrentBid:
            g._avg.currentBid !== null
              ? Math.round(g._avg.currentBid * 100) / 100
              : null,
        }))
        .sort((a, b) => b.lotCount - a.lotCount);
    });

    const makes = search
      ? allMakes.filter((m) => m.make.toLowerCase().includes(search))
      : allMakes;

    return {
      data: makes,
      meta: { total: makes.length, cached: hit },
      headers: {
        "X-Cache": hit ? "HIT" : "MISS",
        "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300",
      },
    };
  });
}
