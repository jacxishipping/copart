import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireRole, HttpError } from "@/lib/auth";
import {
  PAGE_MAX,
  buildLotWhere,
  buildLotOrderBy,
} from "@/lib/lot-query";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function n(v: string | null, def: number): number {
  const x = Number(v);
  return Number.isFinite(x) ? x : def;
}

export async function GET(req: Request) {
  try {
    await requireRole("viewer");
    const u = new URL(req.url);
    const q = u.searchParams;

    const page = Math.max(1, n(q.get("page"), 1));
    const perPage = Math.min(PAGE_MAX, Math.max(1, n(q.get("perPage"), 50)));
    const { sort, dir, orderBy } = buildLotOrderBy(q.get("sort"), q.get("dir"));
    const where = buildLotWhere(q);

    const [total, rows] = await Promise.all([
      prisma.lot.count({ where }),
      prisma.lot.findMany({
        where,
        orderBy: orderBy as never,
        skip: (page - 1) * perPage,
        take: perPage,
        select: {
          lotNumber: true,
          year: true,
          make: true,
          model: true,
          trim: true,
          damage: true,
          odometer: true,
          odometerMiles: true,
          currentBid: true,
          buyNow: true,
          keysPresent: true,
          retailValue: true,
          minBid: true,
          auctionDate: true,
          yardName: true,
          yardState: true,
          titleState: true,
          saleStatus: true,
          fuel: true,
          drive: true,
          imageCount: true,
          images: true,
          detailEnriched: true,
          vin: true,
          lotUrl: true,
        },
      }),
    ]);

    return NextResponse.json({
      total,
      page,
      perPage,
      pages: Math.max(1, Math.ceil(total / perPage)),
      sort,
      dir,
      rows,
    });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "error" },
      { status }
    );
  }
}
