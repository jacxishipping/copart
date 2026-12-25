import { prisma } from "@/lib/db";
import { buildLotWhere } from "@/lib/lot-query";
import {
  LOT_SUMMARY_SELECT,
  corsPreflight,
  parsePagination,
  serializeLotSummary,
  withApiV1,
} from "@/lib/api-v1";
import { estimateCopartCost } from "../../../../../shared/copart-fees.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return corsPreflight();
}

export function GET(req: Request) {
  return withApiV1(req, { scope: "read" }, async ({ url }) => {
    const q = url.searchParams;
    const { page, perPage } = parsePagination(q, 25, 100);
    const minDiscountPct = Math.max(0, Math.min(95, Number(q.get("minDiscountPct") ?? 25) || 25));
    const minRetail = Math.max(1000, Number(q.get("minRetail") ?? 5000) || 5000);
    const maxBid = Number(q.get("maxBid") ?? 0);
    const shipping = Math.max(0, Number(q.get("shipping") ?? 0) || 0);

    const baseWhere = buildLotWhere(q) as Record<string, unknown>;
    const where: Record<string, unknown> = {
      ...baseWhere,
      retailValue: {
        ...(typeof baseWhere.retailValue === "object" && baseWhere.retailValue
          ? (baseWhere.retailValue as Record<string, unknown>)
          : {}),
        gte: minRetail,
      },
      currentBid: {
        ...(typeof baseWhere.currentBid === "object" && baseWhere.currentBid
          ? (baseWhere.currentBid as Record<string, unknown>)
          : {}),
        gt: 0,
        ...(Number.isFinite(maxBid) && maxBid > 0 ? { lte: maxBid } : {}),
      },
      soldPrice: null,
    };

    // Fetch a bounded candidate pool of highest-retail active lots and rank by net discount & deal score.
    const candidates = await prisma.lot.findMany({
      where: where as never,
      orderBy: [{ retailValue: { sort: "desc", nulls: "last" } }],
      take: 500,
      select: LOT_SUMMARY_SELECT,
    });

    const scored = candidates
      .map((row) => {
        const est = estimateCopartCost({
          bid: row.currentBid ?? 0,
          retailValue: row.retailValue,
          titleType: row.titleType,
          shipping,
        });
        const discountPct = est.discountPct ?? 0;
        const runsBonus = /runs and drives/i.test(row.condition ?? "") ? 12 : 0;
        const keysBonus = /^yes$/i.test(row.keysPresent ?? "") ? 5 : 0;
        const dealScore = Math.max(
          0,
          Math.min(100, Math.round(discountPct * 0.9 + runsBonus + keysBonus))
        );
        return {
          ...serializeLotSummary(row as unknown as Record<string, unknown>),
          deal: {
            score: dealScore,
            discountPct,
            estimatedEquity: est.estimatedEquity,
            totalOutTheDoor: est.totalOutTheDoor,
            totalCopartFees: est.totalCopartFees,
            recommendedMaxBid: est.recommendedMaxBid,
          },
        };
      })
      .filter((item) => item.deal.discountPct >= minDiscountPct)
      .sort((a, b) => b.deal.score - a.deal.score || (b.deal.estimatedEquity ?? 0) - (a.deal.estimatedEquity ?? 0));

    const total = scored.length;
    const slice = scored.slice((page - 1) * perPage, page * perPage);

    return {
      data: slice,
      meta: {
        total,
        page,
        perPage,
        pages: Math.max(1, Math.ceil(total / perPage)),
        minDiscountPct,
        minRetail,
        candidatePool: candidates.length,
      },
    };
  });
}
