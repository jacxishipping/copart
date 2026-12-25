import { prisma } from "@/lib/db";
import { dateRange } from "@/lib/lot-query";
import {
  corsPreflight,
  parsePagination,
  serializeSale,
  withApiV1,
} from "@/lib/api-v1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SALE_SORT = new Set(["saleDate", "inventoryCount", "yardName", "state", "scrapedAt"]);

export function OPTIONS() {
  return corsPreflight();
}

export function GET(req: Request) {
  return withApiV1(req, { scope: "read" }, async ({ url }) => {
    const q = url.searchParams;
    const { page, perPage, skip } = parsePagination(q, 50, 200);

    const where: Record<string, unknown> = {};
    const state = (q.get("state") ?? "").trim();
    if (state) where.state = { equals: state, mode: "insensitive" };

    const yard = (q.get("yard") ?? "").trim();
    if (yard) where.yardNumber = { equals: yard, mode: "insensitive" };

    const status = (q.get("status") ?? "").trim();
    if (status) where.saleStatus = { equals: status, mode: "insensitive" };

    const dates = dateRange(q.get("dateFrom"), q.get("dateTo"));
    if (dates) where.saleDate = dates;

    const search = (q.get("q") ?? "").trim();
    if (search) {
      where.OR = [
        { id: { contains: search, mode: "insensitive" } },
        { yardName: { contains: search, mode: "insensitive" } },
        { state: { contains: search, mode: "insensitive" } },
      ];
    }

    const sortRaw = q.get("sort") ?? "saleDate";
    const sort = SALE_SORT.has(sortRaw) ? sortRaw : "saleDate";
    const dir = q.get("dir") === "desc" ? "desc" : "asc";

    const [total, rows] = await Promise.all([
      prisma.sale.count({ where: where as never }),
      prisma.sale.findMany({
        where: where as never,
        orderBy: [{ [sort]: { sort: dir, nulls: "last" } }] as never,
        skip,
        take: perPage,
        include: { _count: { select: { lots: true } } },
      }),
    ]);

    return {
      data: rows.map((r) => serializeSale(r as unknown as Record<string, unknown>)),
      meta: {
        total,
        page,
        perPage,
        pages: Math.max(1, Math.ceil(total / perPage)),
        sort,
        dir,
      },
    };
  });
}
