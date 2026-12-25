import { prisma } from "@/lib/db";
import {
  ApiV1Error,
  corsPreflight,
  parsePagination,
  withApiV1,
} from "@/lib/api-v1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return corsPreflight();
}

export function GET(
  req: Request,
  ctx: { params: Promise<{ lotNumber: string }> }
) {
  return withApiV1(req, { scope: "read" }, async ({ url }) => {
    const { lotNumber } = await ctx.params;
    const exists = await prisma.lot.findUnique({
      where: { lotNumber },
      select: { lotNumber: true },
    });
    if (!exists) {
      throw new ApiV1Error(404, "LOT_NOT_FOUND", `Lot ${lotNumber} was not found.`);
    }

    const { page, perPage, skip } = parsePagination(url.searchParams, 50, 200);
    const [total, bids] = await Promise.all([
      prisma.bid.count({ where: { lotNumber } }),
      prisma.bid.findMany({
        where: { lotNumber },
        orderBy: { ts: "desc" },
        skip,
        take: perPage,
      }),
    ]);

    return {
      data: bids,
      meta: {
        lotNumber,
        total,
        page,
        perPage,
        pages: Math.max(1, Math.ceil(total / perPage)),
      },
    };
  });
}
