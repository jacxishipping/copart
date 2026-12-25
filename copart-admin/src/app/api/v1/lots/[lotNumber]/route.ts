import { prisma } from "@/lib/db";
import {
  ApiV1Error,
  corsPreflight,
  serializeLotDetail,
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
  return withApiV1(req, { scope: "read" }, async () => {
    const { lotNumber } = await ctx.params;
    const lot = await prisma.lot.findUnique({
      where: { lotNumber },
      include: { sale: true },
    });
    if (!lot) {
      throw new ApiV1Error(404, "LOT_NOT_FOUND", `Lot ${lotNumber} was not found.`);
    }

    const [recentBids, pricePoints] = await Promise.all([
      prisma.bid.findMany({
        where: { lotNumber },
        orderBy: { ts: "desc" },
        take: 20,
      }),
      prisma.lotPrice.findMany({
        where: { lotNumber },
        orderBy: { observedAt: "asc" },
        take: 200,
        select: { currentBid: true, buyNow: true, observedAt: true },
      }),
    ]);

    let min: number | null = null;
    let max: number | null = null;
    let first: number | null = null;
    let last: number | null = null;
    let lastObservedAt: Date | null = null;
    for (const pt of pricePoints) {
      if (first === null) first = pt.currentBid;
      last = pt.currentBid;
      lastObservedAt = pt.observedAt;
      if (min === null || pt.currentBid < min) min = pt.currentBid;
      if (max === null || pt.currentBid > max) max = pt.currentBid;
    }

    const { sale, ...lotRest } = lot;
    return {
      data: serializeLotDetail(lotRest as unknown as Record<string, unknown>, {
        sale: sale ? (sale as unknown as Record<string, unknown>) : null,
        recentBids,
        priceSummary: {
          count: pricePoints.length,
          first,
          last,
          min,
          max,
          change: first !== null && last !== null ? last - first : null,
          lastObservedAt,
        },
      }),
    };
  });
}
