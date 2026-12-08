import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireRole, HttpError } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await requireRole("viewer");

    const [lots, sales, enriched, negatives, withImages, agg] =
      await Promise.all([
        prisma.lot.count(),
        prisma.sale.count(),
        prisma.lot.count({ where: { detailEnriched: 1 } }),
        prisma.lot.count({ where: { retailValue: { lt: 0 } } }),
        prisma.lot.count({ where: { imageCount: { gt: 0 } } }),
        prisma.lot.aggregate({
          _sum: { currentBid: true },
          _max: { scrapedAt: true },
        }),
      ]);

    const total = lots || 1;
    return NextResponse.json({
      lots,
      sales,
      enriched,
      yards: await prisma.lot
        .findMany({
          where: { yard: { not: null } },
          distinct: ["yard"],
          select: { yard: true },
        })
        .then((r) => r.length),
      negatives,
      sumCurrentBid: agg._sum.currentBid ?? 0,
      lastScraped: agg._max.scrapedAt,
      coverage: {
        images: +(100 * (withImages / total)).toFixed(1),
        enriched: +(100 * (enriched / total)).toFixed(1),
      },
    });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "error" },
      { status }
    );
  }
}
