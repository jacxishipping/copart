import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireRole, HttpError } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Allowlist of sortable columns — never interpolate user input into SQL. */
const SORTABLE = new Set([
  "auctionDate",
  "currentBid",
  "retailValue",
  "odometer",
  "odometerMiles",
  "year",
  "make",
  "model",
  "damage",
  "yardState",
  "scrapedAt",
  "lotNumber",
]);

const PAGE_MAX = 200;

/**
 * Multi-value category filters. The client sends repeated params
 * (?damage=FRONT%20END&damage=REAR%20END) and we OR within a facet, AND across
 * facets -- the standard faceted-search semantics.
 *
 * Field names come from this map, never from the query string.
 */
const FACET_FIELDS = {
  make: "make",
  damage: "damage",
  state: "yardState",
  fuel: "fuel",
  drive: "drive",
  saleStatus: "saleStatus",
  titleState: "titleState",
  titleType: "titleType",
} as const;

const MAX_VALUES_PER_FACET = 40;

function n(v: string | null, def: number): number {
  const x = Number(v);
  return Number.isFinite(x) ? x : def;
}

export async function GET(req: Request) {
  try {
    await requireRole("viewer");
    const u = new URL(req.url);
    const q = u.searchParams;

    const page = Math.max(1, n(q.get("page"), 1));
    const perPage = Math.min(PAGE_MAX, Math.max(1, n(q.get("perPage"), 50)));
    const sortRaw = q.get("sort") ?? "scrapedAt";
    const sort = SORTABLE.has(sortRaw) ? sortRaw : "scrapedAt";
    const dir = q.get("dir") === "asc" ? "asc" : "desc";

    const where: Record<string, unknown> = {};
    const search = (q.get("q") ?? "").trim();
    if (search) {
      where.OR = [
        { lotNumber: { contains: search, mode: "insensitive" } },
        { vin: { contains: search, mode: "insensitive" } },
        { make: { contains: search, mode: "insensitive" } },
        { model: { contains: search, mode: "insensitive" } },
        { trim: { contains: search, mode: "insensitive" } },
        { lotDescription: { contains: search, mode: "insensitive" } },
      ];
    }

    // Faceted filters: repeated params, OR within a facet, AND across facets.
    for (const [param, field] of Object.entries(FACET_FIELDS)) {
      const vals = q
        .getAll(param)
        .map((v) => v.trim())
        .filter(Boolean)
        .slice(0, MAX_VALUES_PER_FACET);
      if (!vals.length) continue;
      where[field] =
        vals.length === 1
          ? { equals: vals[0], mode: "insensitive" }
          : { in: vals, mode: "insensitive" };
    }

    if (q.get("enriched") === "1") where.detailEnriched = 1;

    // Numeric ranges. Mileage uses the parsed odometerMiles projection so the
    // comparison is numeric rather than lexicographic on the text column.
    const milesMin = q.get("milesMin");
    const milesMax = q.get("milesMax");
    if (milesMin || milesMax) {
      const range: Record<string, number> = {};
      const lo = Number(milesMin);
      const hi = Number(milesMax);
      if (Number.isFinite(lo)) range.gte = lo;
      if (Number.isFinite(hi)) range.lte = hi;
      if (Object.keys(range).length) where.odometerMiles = range;
    }

    const bidMin = q.get("bidMin");
    const bidMax = q.get("bidMax");
    if (bidMin || bidMax) {
      const range: Record<string, number> = {};
      const lo = Number(bidMin);
      const hi = Number(bidMax);
      if (Number.isFinite(lo)) range.gte = lo;
      if (Number.isFinite(hi)) range.lte = hi;
      if (Object.keys(range).length) where.currentBid = range;
    }

    const yearMin = q.get("yearMin");
    const yearMax = q.get("yearMax");
    if (yearMin || yearMax) {
      const range: Record<string, number> = {};
      const lo = Number(yearMin);
      const hi = Number(yearMax);
      if (Number.isFinite(lo)) range.gte = lo;
      if (Number.isFinite(hi)) range.lte = hi;
      if (Object.keys(range).length) where.year = range;
    }

    const [total, rows] = await Promise.all([
      prisma.lot.count({ where }),
      prisma.lot.findMany({
        where,
        // Postgres sorts NULLs first on DESC, so a lot with no scraped value
        // would outrank every real row. Push NULLs last in both directions:
        // a missing odometer is not "the highest mileage".
        orderBy: [{ [sort]: { sort: dir, nulls: "last" } }] as never,
        skip: (page - 1) * perPage,
        take: perPage,
        select: {
          lotNumber: true,
          year: true,
          make: true,
          model: true,
          trim: true,
          damage: true,
          odometer: true,
          odometerMiles: true,
          currentBid: true,
          retailValue: true,
          minBid: true,
          auctionDate: true,
          yardName: true,
          yardState: true,
          titleState: true,
          saleStatus: true,
          fuel: true,
          drive: true,
          imageCount: true,
          detailEnriched: true,
          vin: true,
          lotUrl: true,
        },
      }),
    ]);

    return NextResponse.json({
      total,
      page,
      perPage,
      pages: Math.max(1, Math.ceil(total / perPage)),
      sort,
      dir,
      rows,
    });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "error" },
      { status }
    );
  }
}
