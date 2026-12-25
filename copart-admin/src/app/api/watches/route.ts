import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireRole, HttpError, audit } from "@/lib/auth";
import { archiveLotIfNeeded } from "../../../../shared/r2.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_WATCHES = 500;
const NOTE_MAX = 500;

export async function GET() {
  try {
    const p = await requireRole("viewer");
    const watches = await prisma.watch.findMany({
      where: { userId: p.userId },
      orderBy: { createdAt: "desc" },
      take: MAX_WATCHES,
      include: {
        lot: {
          select: {
            lotNumber: true,
            year: true,
            make: true,
            model: true,
            damage: true,
            currentBid: true,
            retailValue: true,
            auctionDate: true,
            yardState: true,
            saleStatus: true,
            odometerMiles: true,
          },
        },
      },
    });

    // Flag the thing the user actually cares about: is it under their target?
    const rows = watches.map((w) => ({
      ...w,
      belowTarget:
        w.targetPrice !== null &&
        w.lot.currentBid !== null &&
        w.lot.currentBid !== undefined &&
        w.lot.currentBid <= w.targetPrice,
    }));

    return NextResponse.json({ watches: rows });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "error" },
      { status }
    );
  }
}

export async function POST(req: Request) {
  try {
    const p = await requireRole("viewer");
    const body = await req.json().catch(() => ({}));
    const lotNumber = String(body?.lotNumber ?? "").trim();
    if (!lotNumber) {
      return NextResponse.json({ error: "lotNumber is required" }, { status: 400 });
    }

    // Verify the lot exists: Watch has an FK, so a bad number would 500.
    const lot = await prisma.lot.findUnique({
      where: { lotNumber },
      select: { lotNumber: true },
    });
    if (!lot) {
      return NextResponse.json({ error: "Unknown lot" }, { status: 404 });
    }

    const count = await prisma.watch.count({ where: { userId: p.userId } });
    if (count >= MAX_WATCHES) {
      return NextResponse.json(
        { error: `Limit of ${MAX_WATCHES} watched lots reached.` },
        { status: 409 }
      );
    }

    let targetPrice: number | null = null;
    if (body?.targetPrice !== undefined && body?.targetPrice !== null && body?.targetPrice !== "") {
      const n = Number(body.targetPrice);
      if (!Number.isFinite(n) || n < 0) {
        return NextResponse.json({ error: "Invalid target price" }, { status: 400 });
      }
      targetPrice = n;
    }

    const watch = await prisma.watch.upsert({
      where: { userId_lotNumber: { userId: p.userId, lotNumber } },
      create: {
        userId: p.userId,
        lotNumber,
        note: body?.note ? String(body.note).slice(0, NOTE_MAX) : null,
        targetPrice,
      },
      update: {
        note: body?.note !== undefined ? String(body.note).slice(0, NOTE_MAX) : undefined,
        targetPrice,
      },
    });
    void archiveLotIfNeeded(prisma, lotNumber, 12).catch(() => {});
    await audit(p, "watch.add", lotNumber);
    return NextResponse.json({ watch }, { status: 201 });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "error" },
      { status }
    );
  }
}

export async function DELETE(req: Request) {
  try {
    const p = await requireRole("viewer");
    const lotNumber = new URL(req.url).searchParams.get("lot");
    if (!lotNumber) {
      return NextResponse.json({ error: "lot is required" }, { status: 400 });
    }
    const res = await prisma.watch.deleteMany({
      where: { userId: p.userId, lotNumber },
    });
    if (res.count === 0) {
      return NextResponse.json({ error: "not found" }, { status: 404 });
    }
    await audit(p, "watch.remove", lotNumber);
    return NextResponse.json({ ok: true });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "error" },
      { status }
    );
  }
}
