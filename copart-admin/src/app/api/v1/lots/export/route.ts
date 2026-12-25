import { prisma } from "@/lib/db";
import { audit } from "@/lib/auth";
import { buildLotOrderBy, buildLotWhere } from "@/lib/lot-query";
import { ApiV1Error, corsPreflight, withApiV1 } from "@/lib/api-v1";
import { csvSafeCell } from "@/lib/v1-validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CSV_MAX = 50_000;
const JSON_MAX = 10_000;

const COLUMNS = [
  { key: "lotNumber", label: "lot_number" },
  { key: "year", label: "year" },
  { key: "make", label: "make" },
  { key: "model", label: "model" },
  { key: "trim", label: "trim" },
  { key: "vin", label: "vin" },
  { key: "damage", label: "damage" },
  { key: "secondaryDamage", label: "secondary_damage" },
  { key: "condition", label: "condition" },
  { key: "odometer", label: "odometer" },
  { key: "odometerMiles", label: "odometer_miles" },
  { key: "currentBid", label: "current_bid" },
  { key: "buyNow", label: "buy_now" },
  { key: "retailValue", label: "retail_value" },
  { key: "auctionDate", label: "auction_date" },
  { key: "yard", label: "yard" },
  { key: "yardName", label: "yard_name" },
  { key: "yardState", label: "yard_state" },
  { key: "titleType", label: "title_type" },
  { key: "titleState", label: "title_state" },
  { key: "saleStatus", label: "sale_status" },
  { key: "lotUrl", label: "lot_url" },
] as const;

export function OPTIONS() {
  return corsPreflight();
}

export function GET(req: Request) {
  return withApiV1(req, { scope: "read" }, async ({ url, principal }) => {
    const q = url.searchParams;
    const fmt = (q.get("format") ?? "csv").toLowerCase();
    if (fmt !== "csv" && fmt !== "json" && fmt !== "ndjson") {
      throw new ApiV1Error(
        400,
        "INVALID_FORMAT",
        "format must be one of: csv, json, ndjson."
      );
    }

    const where = buildLotWhere(q);
    const { orderBy } = buildLotOrderBy(q.get("sort"), q.get("dir"));
    const cap = fmt === "csv" ? CSV_MAX : JSON_MAX;
    const limitParam = Number(q.get("limit"));
    const take =
      Number.isFinite(limitParam) && limitParam >= 1
        ? Math.min(cap, Math.trunc(limitParam))
        : cap;

    const select = Object.fromEntries(COLUMNS.map((c) => [c.key, true])) as never;
    const [total, rows] = await Promise.all([
      prisma.lot.count({ where }),
      prisma.lot.findMany({ where, orderBy: orderBy as never, take, select }),
    ]);

    const truncated = total > rows.length;
    const stamp = new Date().toISOString().slice(0, 10);

    if (principal) {
      await audit(
        {
          userId: principal.userId,
          email: principal.email,
          role: principal.role,
          sessionId: principal.apiKeyId ?? "session",
        },
        "api.lots.export",
        `${rows.length} rows (${fmt})`,
        { truncated }
      );
    }

    const commonHeaders = {
      "cache-control": "no-store",
      "X-Export-Rows": String(rows.length),
      "X-Export-Total": String(total),
      "X-Export-Truncated": String(truncated),
    };

    if (fmt === "json") {
      return {
        data: rows,
        meta: { exported: rows.length, total, truncated, format: "json" },
        headers: commonHeaders,
      };
    }

    if (fmt === "ndjson") {
      const body = rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : "");
      return new Response(body, {
        headers: {
          ...commonHeaders,
          "content-type": "application/x-ndjson; charset=utf-8",
          "content-disposition": `attachment; filename="copart-lots-${stamp}.ndjson"`,
        },
      });
    }

    const header = COLUMNS.map((c) => c.label).join(",");
    const body = rows
      .map((r) =>
        COLUMNS.map((c) => csvSafeCell((r as Record<string, unknown>)[c.key])).join(",")
      )
      .join("\r\n");

    return new Response(`${header}\r\n${body}\r\n`, {
      headers: {
        ...commonHeaders,
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="copart-lots-${stamp}.csv"`,
      },
    });
  });
}
