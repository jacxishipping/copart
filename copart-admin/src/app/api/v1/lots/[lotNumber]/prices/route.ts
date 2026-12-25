import { prisma } from "@/lib/db";
import { ApiV1Error, corsPreflight, withApiV1 } from "@/lib/api-v1";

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
    const lot = await prisma.lot.findUnique({
      where: { lotNumber },
      select: {
        lotNumber: true,
        currentBid: true,
        buyNow: true,
        retailValue: true,
        auctionDate: true,
        saleStatus: true,
      },
    });
    if (!lot) {
      throw new ApiV1Error(404, "LOT_NOT_FOUND", `Lot ${lotNumber} was not found.`);
    }

    const limitRaw = Number(url.searchParams.get("limit"));
    const take =
      Number.isFinite(limitRaw) && limitRaw >= 1
        ? Math.min(1000, Math.trunc(limitRaw))
        : 500;

    const points = await prisma.lotPrice.findMany({
      where: { lotNumber },
      orderBy: { observedAt: "asc" },
      take,
      select: { currentBid: true, buyNow: true, source: true, observedAt: true },
    });

    let min: number | null = null;
    let max: number | null = null;
    let first: number | null = null;
    let last: number | null = null;
    let lastObservedAt: Date | null = null;
    for (const pt of points) {
      if (first === null) first = pt.currentBid;
      last = pt.currentBid;
      lastObservedAt = pt.observedAt;
      if (min === null || pt.currentBid < min) min = pt.currentBid;
      if (max === null || pt.currentBid > max) max = pt.currentBid;
    }

    return {
      data: {
        lot,
        points,
        summary: {
          count: points.length,
          first,
          last,
          min,
          max,
          change: first !== null && last !== null ? last - first : null,
          lastObservedAt,
        },
      },
    };
  });
}
