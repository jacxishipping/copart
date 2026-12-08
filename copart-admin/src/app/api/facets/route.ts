import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireRole, HttpError } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Facet = { value: string; count: number };

/** Collapse groupBy output into { value, count }, dropping empty values. */
function toFacet<K extends string>(
  rows: (Record<K, string | null> & { _count: { _all: number } })[],
  key: K
): Facet[] {
  return rows
    .filter((r) => r[key] !== null && r[key] !== "")
    .map((r) => ({ value: r[key] as string, count: r._count._all }))
    .sort((a, b) => b.count - a.count);
}

/**
 * Facet value lists with counts, for the catalog's category sidebar.
 *
 * Each facet is written out explicitly rather than driven by a dynamic column
 * name: Prisma cannot type a computed `by`, and explicit calls keep the
 * allowlist obvious — no query-string value ever reaches a column position.
 */
let cache: { at: number; body: unknown } | null = null;
const TTL_MS = 60_000;

export async function GET() {
  try {
    await requireRole("viewer");

    if (cache && Date.now() - cache.at < TTL_MS) {
      return NextResponse.json(cache.body);
    }

    const [make, damage, saleStatus, yardState, fuel, drive] =
      await Promise.all([
        prisma.lot.groupBy({
          by: ["make"],
          _count: { _all: true },
          where: { make: { not: null } },
        }),
        prisma.lot.groupBy({
          by: ["damage"],
          _count: { _all: true },
          where: { damage: { not: null } },
        }),
        prisma.lot.groupBy({
          by: ["saleStatus"],
          _count: { _all: true },
          where: { saleStatus: { not: null } },
        }),
        prisma.lot.groupBy({
          by: ["yardState"],
          _count: { _all: true },
          where: { yardState: { not: null } },
        }),
        prisma.lot.groupBy({
          by: ["fuel"],
          _count: { _all: true },
          where: { fuel: { not: null } },
        }),
        prisma.lot.groupBy({
          by: ["drive"],
          _count: { _all: true },
          where: { drive: { not: null } },
        }),
      ]);

    // Mileage histogram doubles as a category: buyers think in bands.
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

    const body = {
      facets: {
        make: toFacet(make, "make"),
        damage: toFacet(damage, "damage"),
        saleStatus: toFacet(saleStatus, "saleStatus"),
        yardState: toFacet(yardState, "yardState"),
        fuel: toFacet(fuel, "fuel"),
        drive: toFacet(drive, "drive"),
      },
      mileage: bands.map((b, i) => ({
        value: `${b.min}-${b.max}`,
        label: b.label,
        count: bandCounts[i],
      })),
      generatedAt: new Date().toISOString(),
    };

    cache = { at: Date.now(), body };
    return NextResponse.json(body);
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "error" },
      { status }
    );
  }
}
