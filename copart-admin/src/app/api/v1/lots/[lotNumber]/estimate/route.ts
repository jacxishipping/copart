import { prisma } from "@/lib/db";
import { ApiV1Error, corsPreflight, withApiV1 } from "@/lib/api-v1";
import { estimateCopartCost } from "../../../../../../../shared/copart-fees.mjs";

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
        year: true,
        make: true,
        model: true,
        titleType: true,
        currentBid: true,
        buyNow: true,
        retailValue: true,
        yardName: true,
        yardState: true,
      },
    });
    if (!lot) {
      throw new ApiV1Error(404, "LOT_NOT_FOUND", `Lot ${lotNumber} was not found.`);
    }

    const q = url.searchParams;
    const bidOverride = q.get("bid");
    const bid =
      bidOverride !== null && bidOverride !== "" && Number.isFinite(Number(bidOverride))
        ? Math.max(0, Number(bidOverride))
        : Number(lot.currentBid ?? 0);
    const shipping = Number(q.get("shipping") ?? 0);
    const targetMarginPct = Number(q.get("targetMarginPct") ?? 35);

    const estimate = estimateCopartCost({
      bid,
      retailValue: lot.retailValue,
      titleType: lot.titleType,
      shipping: Number.isFinite(shipping) ? shipping : 0,
      targetMarginPct: Number.isFinite(targetMarginPct) ? targetMarginPct : 35,
    });

    const buyNowEstimate =
      lot.buyNow && lot.buyNow > 0
        ? estimateCopartCost({
            bid: lot.buyNow,
            retailValue: lot.retailValue,
            titleType: lot.titleType,
            shipping: Number.isFinite(shipping) ? shipping : 0,
            targetMarginPct: Number.isFinite(targetMarginPct) ? targetMarginPct : 35,
          })
        : null;

    return {
      data: {
        lot,
        estimate,
        buyNowEstimate,
      },
    };
  });
}
