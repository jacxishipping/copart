/**
 * Catalog query translation, shared by the panel, the CSV export, and the worker.
 *
 * Lives outside `src/` as plain ESM on purpose: the worker image does not
 * contain `src/`, and a second copy of this logic in the worker is exactly how
 * an alert ends up counting different lots than the catalog shows.
 */

/** Allowlist of sortable columns — never interpolate user input into SQL. */
export const SORTABLE = new Set([
  "auctionDate",
  "currentBid",
  "buyNow",
  "minBid",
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

/** Strict numeric lot number check: Copart lot numbers are 5-12 ASCII digits. */
export function isValidLotNumber(v) {
  return typeof v === "string" && /^\d{5,12}$/.test(v.trim());
}

/**
 * Filter field names shared by the server query builder and the client catalog.
 * Field names come from this map, never from the query string.
 */
export const FACET_FIELDS = {
  source: "source",
  make: "make",
  model: "model",
  trim: "trim",
  damage: "damage",
  state: "yardState",
  fuel: "fuel",
  drive: "drive",
  saleStatus: "saleStatus",
  titleState: "titleState",
  titleType: "titleType",
  keys: "keysPresent",
  bodyStyle: "bodyStyle",
  condition: "condition",
  color: "color",
  yard: "yard",
  saleId: "saleId",
  vehicleType: "vehicleType",
  seller: "seller",
  transmission: "transmission",
};

/** Filters compared numerically or by prefix rather than by exact value. */
export const RANGE_FILTERS = [
  "yearMin",
  "yearMax",
  "milesMin",
  "milesMax",
  "bidMin",
  "bidMax",
  "buyNowMin",
  "buyNowMax",
  "retailMin",
  "retailMax",
  "dateFrom",
  "dateTo",
];

export const MAX_VALUES_PER_FACET = 40;

/** True when the value looks like an ISO date (YYYY-MM-DD). */
export function isIsoDay(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(s);
}

const YEAR_MIN = 1900;
const YEAR_MAX = 2100;

export function numRange(lo, hi) {
  const a = Number(lo);
  const b = Number(hi);
  /** @type {Record<string, number>} */
  const range = {};
  if (lo && Number.isFinite(a)) range.gte = a;
  if (hi && Number.isFinite(b)) range.lte = b;
  return Object.keys(range).length ? range : null;
}

/**
 * String range for a text column holding numbers.
 *
 * `year` is stored as String. Prisma rejects `{ gte: 2020 }` against it with
 * "Expected String ... provided Int" and the request 500s, so the bounds are
 * normalised to 4-digit strings, which stay comparable as text.
 */
export function yearRange(lo, hi) {
  /** @param {string | null} v */
  const clamp = (v) => {
    if (!v) return null;
    const digits = String(v).replace(/[^0-9]/g, "");
    if (!digits) return null;
    let n = Number(digits);
    if (!Number.isFinite(n)) return null;
    n = Math.min(YEAR_MAX, Math.max(YEAR_MIN, Math.trunc(n)));
    return String(n);
  };
  const a = clamp(lo);
  const b = clamp(hi);
  /** @type {Record<string, string>} */
  const range = {};
  if (a) range.gte = a;
  if (b) range.lte = b;
  return Object.keys(range).length ? range : null;
}

/**
 * auctionDate is TEXT holding either `YYYY-MM-DD HH:MM` or a full ISO string.
 * Both start with a zero-padded date, so a day-granularity prefix comparison is
 * correct across them.
 */
export function dateRange(lo, hi) {
  /** @type {Record<string, string>} */
  const range = {};
  const from = String(lo ?? "").trim();
  const to = String(hi ?? "").trim();
  if (isIsoDay(from)) range.gte = from;
  if (isIsoDay(to)) range.lte = `${to}T23:59:59.999Z`;
  return Object.keys(range).length ? range : null;
}

/**
 * Translate catalog query params into a Prisma `where`.
 * @param {URLSearchParams} q
 * @returns {Record<string, unknown>}
 */
export function buildLotWhere(q) {
  /** @type {Record<string, any>} */
  const where = {};

  const search = (q.get("q") ?? "").trim();
  if (search) {
    where.OR = [
      { lotNumber: { contains: search, mode: /** @type {const} */ ("insensitive") } },
      { vin: { contains: search, mode: /** @type {const} */ ("insensitive") } },
      { make: { contains: search, mode: /** @type {const} */ ("insensitive") } },
      { model: { contains: search, mode: /** @type {const} */ ("insensitive") } },
      { trim: { contains: search, mode: /** @type {const} */ ("insensitive") } },
      { lotDescription: { contains: search, mode: /** @type {const} */ ("insensitive") } },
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
        ? { equals: vals[0], mode: /** @type {const} */ ("insensitive") }
        : { in: vals, mode: /** @type {const} */ ("insensitive") };
  }

  if (q.get("enriched") === "1") where.detailEnriched = 1;

  const vin = (q.get("vin") ?? "").trim().replace(/\*+$/, "");
  if (vin) {
    where.vin = { startsWith: vin, mode: /** @type {const} */ ("insensitive") };
  }

  if (q.get("hasImages") === "1") {
    where.imageCount = { gt: 0 };
  }

  const miles = numRange(q.get("milesMin"), q.get("milesMax"));
  if (miles) where.odometerMiles = miles;

  const bid = numRange(q.get("bidMin"), q.get("bidMax"));
  if (bid) where.currentBid = bid;

  // Buy Now is a price the lot offers outright, so 0 means "not offered".
  const buyNow = numRange(q.get("buyNowMin"), q.get("buyNowMax"));
  if (buyNow) {
    where.buyNow =
      buyNow.gte !== undefined && buyNow.gte > 0 ? buyNow : { ...buyNow, gt: 0 };
  } else if (q.get("hasBuyNow") === "1") {
    where.buyNow = { gt: 0 };
  }

  const retail = numRange(q.get("retailMin"), q.get("retailMax"));
  if (retail) where.retailValue = retail;

  const year = yearRange(q.get("yearMin"), q.get("yearMax"));
  if (year) where.year = year;

  const dates = dateRange(q.get("dateFrom"), q.get("dateTo"));
  if (dates) where.auctionDate = dates;

  // "Ending soon" orders by future auctions, so it must also bound the dates:
  // plain ascending order would start with the oldest stored lot.
  if (q.get("sort") === "soon") {
    const today = new Date().toISOString().slice(0, 10);
    const existing = where.auctionDate ?? {};
    const from = existing.gte && existing.gte > today ? existing.gte : today;
    where.auctionDate = { ...existing, gte: from };
  }

  return where;
}

/** Translate sort params into a Prisma orderBy, with a safe default. */
export function buildLotOrderBy(sortRaw, dirRaw) {
  // "soon" is not a column: upcoming auctions, earliest first. The default sort
  // is scrapedAt, so the catalog's first page was dominated by whatever was
  // scraped last rather than what runs next.
  const soon = sortRaw === "soon";
  const sort = soon
    ? "auctionDate"
    : SORTABLE.has(sortRaw ?? "")
      ? sortRaw
      : "scrapedAt";
  const dir = soon ? "asc" : dirRaw === "asc" ? "asc" : "desc";
  // Postgres sorts NULLs first on DESC, so a lot with no scraped value would
  // outrank every real row. A missing odometer is not "the highest mileage".
  return { sort, dir, orderBy: [{ [sort]: { sort: dir, nulls: "last" } }] };
}
