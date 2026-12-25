import { prisma } from "@/lib/db";
import { cacheGetOrSet } from "@/lib/redis";
import { corsPreflight, withApiV1 } from "@/lib/api-v1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Facet = { value: string; count: number };

function toFacet<K extends string>(
  rows: (Record<K, string | null> & { _count: { _all: number } })[],
  key: K
): Facet[] {
  return rows
    .filter((r) => r[key] !== null && r[key] !== "")
    .map((r) => ({ value: r[key] as string, count: r._count._all }))
    .sort((a, b) => b.count - a.count);
}

let cache: { at: number; data: unknown } | null = null;
const TTL_MS = 60_000;

export function OPTIONS() {
  return corsPreflight();
}

export function GET(req: Request) {
  return withApiV1(req, { scope: "read" }, async () => {
    const { value: data, hit } = await cacheGetOrSet("v1:facets", 60, async () => {
      if (cache && Date.now() - cache.at < TTL_MS) return cache.data;

      const [
        make,
        damage,
        saleStatus,
        yardState,
        fuel,
        drive,
        titleType,
        condition,
      ] = await Promise.all([
        prisma.lot.groupBy({ by: ["make"], _count: { _all: true }, where: { make: { not: null } } }),
        prisma.lot.groupBy({ by: ["damage"], _count: { _all: true }, where: { damage: { not: null } } }),
        prisma.lot.groupBy({ by: ["saleStatus"], _count: { _all: true }, where: { saleStatus: { not: null } } }),
        prisma.lot.groupBy({ by: ["yardState"], _count: { _all: true }, where: { yardState: { not: null } } }),
        prisma.lot.groupBy({ by: ["fuel"], _count: { _all: true }, where: { fuel: { not: null } } }),
        prisma.lot.groupBy({ by: ["drive"], _count: { _all: true }, where: { drive: { not: null } } }),
        prisma.lot.groupBy({ by: ["titleType"], _count: { _all: true }, where: { titleType: { not: null } } }),
        prisma.lot.groupBy({ by: ["condition"], _count: { _all: true }, where: { condition: { not: null } } }),
      ]);

      const bands = [
        { label: "0 (not actual)", min: 0, max: 0 },
        { label: "1–25k", min: 1, max: 25_000 },
        { label: "25k–50k", min: 25_001, max: 50_000 },
        { label: "50k–100k", min: 50_001, max: 100_000 },
        { label: "100k–150k", min: 100_001, max: 150_000 },
        { label: "150k+", min: 150_001, max: 10_000_000 },
      ];
      const bandCounts = await Promise.all(
        bands.map((b) =>
          prisma.lot.count({ where: { odometerMiles: { gte: b.min, lte: b.max } } })
        )
      );

      const computed = {
        facets: {
          make: toFacet(make, "make"),
          damage: toFacet(damage, "damage"),
          saleStatus: toFacet(saleStatus, "saleStatus"),
          yardState: toFacet(yardState, "yardState"),
          fuel: toFacet(fuel, "fuel"),
          drive: toFacet(drive, "drive"),
          titleType: toFacet(titleType, "titleType"),
          condition: toFacet(condition, "condition"),
        },
        mileage: bands.map((b, i) => ({
          value: `${b.min}-${b.max}`,
          label: b.label,
          count: bandCounts[i],
        })),
        generatedAt: new Date().toISOString(),
      };
      cache = { at: Date.now(), data: computed };
      return computed;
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
