import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireRole, HttpError } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    await requireRole("viewer");
    const lotNumber = new URL(req.url).searchParams.get("lot");
    if (!lotNumber) {
      return NextResponse.json({ error: "lot is required" }, { status: 400 });
    }

    const lot = await prisma.lot.findUnique({ where: { lotNumber } });
    if (!lot) {
      return NextResponse.json({ error: "not found" }, { status: 404 });
    }

    const bids = await prisma.bid.findMany({
      where: { lotNumber },
      orderBy: { ts: "desc" },
      take: 50,
    });

    return NextResponse.json({ lot, bids });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "error" },
      { status }
    );
  }
}
