import { prisma } from "@/lib/db";
import { requireRole, HttpError, audit } from "@/lib/auth";
import { buildLotWhere, buildLotOrderBy } from "@/lib/lot-query";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Hard cap: a 462k-row export would hold the request until the proxy times out. */
const EXPORT_MAX = 50_000;

const COLUMNS = [
  { key: "lotNumber", label: "lot_number" },
  { key: "year", label: "year" },
  { key: "make", label: "make" },
  { key: "model", label: "model" },
  { key: "trim", label: "trim" },
  { key: "vin", label: "vin" },
  { key: "damage", label: "damage" },
  { key: "odometer", label: "odometer" },
  { key: "odometerMiles", label: "odometer_miles" },
  { key: "currentBid", label: "current_bid" },
  { key: "retailValue", label: "retail_value" },
  { key: "auctionDate", label: "auction_date" },
  { key: "yardName", label: "yard_name" },
  { key: "yardState", label: "yard_state" },
  { key: "titleState", label: "title_state" },
  { key: "saleStatus", label: "sale_status" },
  { key: "lotUrl", label: "lot_url" },
] as const;

/**
 * Neutralise spreadsheet formula injection. A cell beginning with = + - @ or a
 * control char is executed as a formula by Excel/Sheets; lot data is scraped
 * from a third party, so it is untrusted input as far as the user's spreadsheet
 * is concerned.
 */
function safeCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  // Escape quotes, then wrap: RFC 4180.
  if (/[",\n\r]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

export async function GET(req: Request) {
  try {
    const p = await requireRole("viewer");
    const q = new URL(req.url).searchParams;

    const where = buildLotWhere(q);
    const { orderBy } = buildLotOrderBy(q.get("sort"), q.get("dir"));

    const total = await prisma.lot.count({ where });
    const rows = await prisma.lot.findMany({
      where,
      orderBy: orderBy as never,
      take: EXPORT_MAX,
      select: Object.fromEntries(COLUMNS.map((c) => [c.key, true])) as never,
    });

    const header = COLUMNS.map((c) => c.label).join(",");
    const body = rows
      .map((r) =>
        COLUMNS.map((c) => safeCell((r as Record<string, unknown>)[c.key])).join(",")
      )
      .join("\r\n");

    const stamp = new Date().toISOString().slice(0, 10);
    await audit(p, "lots.export", `${rows.length} rows`, {
      filters: Object.keys(where).length,
      truncated: total > rows.length,
    });

    const note = total > rows.length ? `; ${total} matched, capped` : "";
    return new Response(`${header}\r\n${body}\r\n`, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="copart-lots-${stamp}.csv"`,
        "cache-control": "no-store",
        "x-export-rows": String(rows.length),
        "x-export-total": String(total),
        "x-export-note": `exported ${rows.length} rows${note}`,
      },
    });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return new Response(
      JSON.stringify({ error: e instanceof Error ? e.message : "error" }),
      { status, headers: { "content-type": "application/json" } }
    );
  }
}
