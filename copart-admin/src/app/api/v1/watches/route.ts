import { prisma } from "@/lib/db";
import { audit } from "@/lib/auth";
import { ApiV1Error, corsPreflight, withApiV1 } from "@/lib/api-v1";
import { archiveLotIfNeeded } from "../../../../../shared/r2.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_WATCHES = 500;
const NOTE_MAX = 500;

export function OPTIONS() {
  return corsPreflight();
}

export function GET(req: Request) {
  return withApiV1(req, { scope: "read" }, async ({ principal }) => {
    const watches = await prisma.watch.findMany({
      where: { userId: principal!.userId },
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
            buyNow: true,
            retailValue: true,
            auctionDate: true,
            yardState: true,
            saleStatus: true,
            odometerMiles: true,
          },
        },
      },
    });

    const rows = watches.map((w) => ({
      ...w,
      belowTarget:
        w.targetPrice !== null &&
        w.lot.currentBid !== null &&
        w.lot.currentBid !== undefined &&
        w.lot.currentBid <= w.targetPrice,
    }));

    return {
      data: rows,
      meta: { total: rows.length },
    };
  });
}

export function POST(req: Request) {
  return withApiV1(req, { scope: "write" }, async ({ principal }) => {
    const p = principal!;
    const body = await req.json().catch(() => ({}));
    const lotNumber = String(body?.lotNumber ?? "").trim();
    if (!lotNumber) {
      throw new ApiV1Error(400, "VALIDATION_ERROR", "lotNumber is required.");
    }

    const lot = await prisma.lot.findUnique({
      where: { lotNumber },
      select: { lotNumber: true },
    });
    if (!lot) {
      throw new ApiV1Error(404, "LOT_NOT_FOUND", `Lot ${lotNumber} was not found.`);
    }

    const existing = await prisma.watch.findUnique({
      where: { userId_lotNumber: { userId: p.userId, lotNumber } },
      select: { id: true },
    });
    if (!existing) {
      const count = await prisma.watch.count({ where: { userId: p.userId } });
      if (count >= MAX_WATCHES) {
        throw new ApiV1Error(
          409,
          "LIMIT_EXCEEDED",
          `Limit of ${MAX_WATCHES} watched lots reached.`
        );
      }
    }

    let targetPrice: number | null = null;
    if (
      body?.targetPrice !== undefined &&
      body?.targetPrice !== null &&
      body?.targetPrice !== ""
    ) {
      const n = Number(body.targetPrice);
      if (!Number.isFinite(n) || n < 0) {
        throw new ApiV1Error(400, "VALIDATION_ERROR", "Invalid targetPrice.");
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
        note:
          body?.note !== undefined
            ? body.note === null
              ? null
              : String(body.note).slice(0, NOTE_MAX)
            : undefined,
        targetPrice,
      },
    });

    // Automatically preserve photos in Cloudflare R2 for watched lots (non-blocking).
    void archiveLotIfNeeded(prisma, lotNumber, 12).catch(() => {});

    await audit(
      { userId: p.userId, email: p.email, role: p.role, sessionId: p.apiKeyId ?? "session" },
      "api.watch.upsert",
      lotNumber
    );

    return { status: existing ? 200 : 201, data: watch };
  });
}
