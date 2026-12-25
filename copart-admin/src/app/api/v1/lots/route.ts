import { prisma } from "@/lib/db";
import { buildLotOrderBy, buildLotWhere } from "@/lib/lot-query";
import {
  LOT_SUMMARY_SELECT,
  corsPreflight,
  parsePagination,
  serializeLotDetail,
  serializeLotSummary,
  withApiV1,
} from "@/lib/api-v1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return corsPreflight();
}

export function GET(req: Request) {
  return withApiV1(req, { scope: "read" }, async ({ url }) => {
    const q = url.searchParams;
    const { page, perPage, skip } = parsePagination(q, 50);
    const { sort, dir, orderBy } = buildLotOrderBy(q.get("sort"), q.get("dir"));
    const where = buildLotWhere(q);
    const full = q.get("fields") === "full";
    const cursorParam = (q.get("cursor") ?? "").trim();

    // Keyset cursor pagination mode: avoids expensive deep OFFSET scans over 462k lots.
    if (cursorParam) {
      const fetchArgs = {
        where,
        orderBy: [...(orderBy as unknown[]), { lotNumber: "asc" }] as never,
        cursor: { lotNumber: cursorParam },
        skip: 1,
        take: perPage + 1,
      };
      const rows = full
        ? await prisma.lot.findMany(fetchArgs)
        : await prisma.lot.findMany({ ...fetchArgs, select: LOT_SUMMARY_SELECT });

      const hasMore = rows.length > perPage;
      const items = hasMore ? rows.slice(0, perPage) : rows;
      const nextCursor =
        hasMore && items.length > 0 ? items[items.length - 1].lotNumber : null;

      return {
        data: items.map((r) =>
          full
            ? serializeLotDetail(r as unknown as Record<string, unknown>)
            : serializeLotSummary(r as unknown as Record<string, unknown>)
        ),
        meta: {
          mode: "cursor",
          perPage,
          count: items.length,
          hasMore,
          nextCursor,
          sort,
          dir,
          fields: full ? "full" : "summary",
        },
      };
    }

    const [total, rows] = await Promise.all([
      prisma.lot.count({ where }),
      full
        ? prisma.lot.findMany({
            where,
            orderBy: [...(orderBy as unknown[]), { lotNumber: "asc" }] as never,
            skip,
            take: perPage,
          })
        : prisma.lot.findMany({
            where,
            orderBy: [...(orderBy as unknown[]), { lotNumber: "asc" }] as never,
            skip,
            take: perPage,
            select: LOT_SUMMARY_SELECT,
          }),
    ]);

    const pages = Math.max(1, Math.ceil(total / perPage));
    const nextCursor =
      page < pages && rows.length > 0 ? rows[rows.length - 1].lotNumber : null;

    return {
      data: rows.map((r) =>
        full
          ? serializeLotDetail(r as unknown as Record<string, unknown>)
          : serializeLotSummary(r as unknown as Record<string, unknown>)
      ),
      meta: {
        mode: "page",
        total,
        page,
        perPage,
        pages,
        hasMore: page < pages,
        nextCursor,
        sort,
        dir,
        fields: full ? "full" : "summary",
      },
    };
  });
}
