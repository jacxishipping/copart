import { prisma } from "@/lib/db";
import {
  ApiV1Error,
  LOT_SUMMARY_SELECT,
  corsPreflight,
  serializeLotSummary,
  withApiV1,
} from "@/lib/api-v1";
import { computeYearBand } from "@/lib/v1-validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function quantile(sorted: number[], p: number): number | null {
  if (!sorted.length) return null;
  const idx = Math.floor((sorted.length - 1) * p);
  return Math.round(sorted[idx] * 100) / 100;
}

function avg(nums: number[]): number | null {
  if (!nums.length) return null;
  return Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 100) / 100;
}

export function OPTIONS() {
  return corsPreflight();
}

export function GET(req: Request) {
  return withApiV1(req, { scope: "read" }, async ({ url }) => {
    const q = url.searchParams;
    const make = (q.get("make") ?? "").trim();
    const model = (q.get("model") ?? "").trim();
    if (!make || !model) {
      throw new ApiV1Error(
        400,
        "VALIDATION_ERROR",
        "Both 'make' and 'model' query parameters are required."
      );
    }

    const year = q.get("year");
    const yearDelta = Math.min(10, Math.max(0, Number(q.get("yearDelta") ?? 2) || 2));
    const yearBand = computeYearBand(year, yearDelta);
    const damage = (q.get("damage") ?? "").trim();
    const limit = Math.min(50, Math.max(1, Number(q.get("limit") ?? 15) || 15));

    const where: Record<string, unknown> = {
      make: { equals: make, mode: "insensitive" },
      model: { equals: model, mode: "insensitive" },
      ...(yearBand ? { year: yearBand } : {}),
      ...(damage ? { damage: { equals: damage, mode: "insensitive" } } : {}),
    };

    const rows = await prisma.lot.findMany({
      where: where as never,
      orderBy: [{ scrapedAt: { sort: "desc", nulls: "last" } }],
      take: 500,
      select: {
        ...LOT_SUMMARY_SELECT,
        soldPrice: true,
        soldAt: true,
      },
    });

    const bids = rows
      .map((r) => r.currentBid)
      .filter((v): v is number => typeof v === "number" && v > 0)
      .sort((a, b) => a - b);

    const soldPrices = rows
      .map((r) => r.soldPrice)
      .filter((v): v is number => typeof v === "number" && v > 0)
      .sort((a, b) => a - b);

    const retails = rows
      .map((r) => r.retailValue)
      .filter((v): v is number => typeof v === "number" && v > 0);

    return {
      data: {
        query: { make, model, year: year ?? null, yearBand, damage: damage || null },
        stats: {
          sampleSize: rows.length,
          activeWithBids: bids.length,
          soldCount: soldPrices.length,
          avgCurrentBid: avg(bids),
          medianCurrentBid: quantile(bids, 0.5),
          p25CurrentBid: quantile(bids, 0.25),
          p75CurrentBid: quantile(bids, 0.75),
          avgSoldPrice: avg(soldPrices),
          medianSoldPrice: quantile(soldPrices, 0.5),
          avgRetailValue: avg(retails),
        },
        comps: rows.slice(0, limit).map((r) => ({
          ...serializeLotSummary(r as unknown as Record<string, unknown>),
          soldPrice: r.soldPrice,
          soldAt: r.soldAt,
        })),
      },
    };
  });
}
