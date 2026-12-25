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

    const [total, rows] = await Promise.all([
      prisma.lot.count({ where }),
      full
        ? prisma.lot.findMany({ where, orderBy: orderBy as never, skip, take: perPage })
        : prisma.lot.findMany({
            where,
            orderBy: orderBy as never,
            skip,
            take: perPage,
            select: LOT_SUMMARY_SELECT,
          }),
    ]);

    return {
      data: rows.map((r) =>
        full
          ? serializeLotDetail(r as unknown as Record<string, unknown>)
          : serializeLotSummary(r as unknown as Record<string, unknown>)
      ),
      meta: {
        total,
        page,
        perPage,
        pages: Math.max(1, Math.ceil(total / perPage)),
        sort,
        dir,
        fields: full ? "full" : "summary",
      },
    };
  });
}
