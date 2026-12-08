import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireRole, HttpError } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Bid history for one lot. Lot.currentBid is mutable and keeps no past, so
 * without LotPrice there is no way to answer "did interest dry up?".
 */
export async function GET(req: Request) {
  try {
    await requireRole("viewer");
    const lotNumber = new URL(req.url).searchParams.get("lot");
    if (!lotNumber) {
      return NextResponse.json({ error: "lot is required" }, { status: 400 });
    }

    const lot = await prisma.lot.findUnique({
      where: { lotNumber },
      select: {
        lotNumber: true,
        currentBid: true,
        retailValue: true,
        auctionDate: true,
        saleStatus: true,
      },
    });
    if (!lot) {
      return NextResponse.json({ error: "not found" }, { status: 404 });
    }

    const points = await prisma.lotPrice.findMany({
      where: { lotNumber },
      orderBy: { observedAt: "asc" },
      take: 500,
      select: { currentBid: true, buyNow: true, source: true, observedAt: true },
    });

    // Summarise rather than make every caller re-derive it.
    let min = null;
    let max = null;
    let first = null;
    let last = null;
    let observedAt = null;
    for (const pt of points) {
      if (first === null) first = pt.currentBid;
      last = pt.currentBid;
      observedAt = pt.observedAt;
      if (min === null || pt.currentBid < min) min = pt.currentBid;
      if (max === null || pt.currentBid > max) max = pt.currentBid;
    }

    return NextResponse.json({
      lot,
      points,
      summary: {
        count: points.length,
        first,
        last,
        min,
        max,
        change: first !== null && last !== null ? last - first : null,
        lastObservedAt: observedAt,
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
