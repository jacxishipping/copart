import "server-only";

/** Allowlist of sortable columns — never interpolate user input into SQL. */
export const SORTABLE = new Set([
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

export const PAGE_MAX = 200;

// Defined in a client-safe module so the catalog UI can share the same list.
export { FACET_FIELDS } from "./lot-fields";
import { FACET_FIELDS } from "./lot-fields";

const MAX_VALUES_PER_FACET = 40;

function numRange(
  lo: string | null,
  hi: string | null
): Record<string, number> | null {
  const a = Number(lo);
  const b = Number(hi);
  const range: Record<string, number> = {};
  if (lo && Number.isFinite(a)) range.gte = a;
  if (hi && Number.isFinite(b)) range.lte = b;
  return Object.keys(range).length ? range : null;
}

/**
 * Translate catalog query params into a Prisma `where`.
 * Shared by the JSON endpoint and the CSV export so the two can never disagree
 * about what a filter means.
 */
export function buildLotWhere(q: URLSearchParams): Record<string, unknown> {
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

  // Mileage uses the parsed odometerMiles projection so the comparison is
  // numeric rather than lexicographic on the text column.
  const miles = numRange(q.get("milesMin"), q.get("milesMax"));
  if (miles) where.odometerMiles = miles;

  const bid = numRange(q.get("bidMin"), q.get("bidMax"));
  if (bid) where.currentBid = bid;

  const year = numRange(q.get("yearMin"), q.get("yearMax"));
  if (year) where.year = year;

  return where;
}

export function buildLotOrderBy(
  sortRaw: string | null,
  dirRaw: string | null
): { sort: string; dir: "asc" | "desc"; orderBy: unknown } {
  const sort = SORTABLE.has(sortRaw ?? "") ? (sortRaw as string) : "scrapedAt";
  const dir: "asc" | "desc" = dirRaw === "asc" ? "asc" : "desc";
  // Postgres sorts NULLs first on DESC, so a lot with no scraped value would
  // outrank every real row. Push NULLs last in both directions: a missing
  // odometer is not "the highest mileage".
  return { sort, dir, orderBy: [{ [sort]: { sort: dir, nulls: "last" } }] };
}
