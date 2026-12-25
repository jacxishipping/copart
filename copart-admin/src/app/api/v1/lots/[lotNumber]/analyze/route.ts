import { prisma } from "@/lib/db";
import { isValidLotNumber } from "@/lib/lot-query";
import { analyzeLotWithAi } from "@/lib/ai-analyzer";
import { ApiV1Error, corsPreflight, withApiV1 } from "@/lib/api-v1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return corsPreflight();
}

/**
 * POST /api/v1/lots/[lotNumber]/analyze
 * Runs damage, repair-cost, risk-flag, and Buy/Consider/Pass underwriting on a lot.
 * Automatically enhances with Gemini Vision when GEMINI_API_KEY is configured.
 */
export function POST(
  req: Request,
  ctx: { params: Promise<{ lotNumber: string }> }
) {
  return withApiV1(req, { scope: "read" }, async () => {
    const { lotNumber } = await ctx.params;
    if (!isValidLotNumber(lotNumber)) {
      throw new ApiV1Error(400, "INVALID_LOT_NUMBER", "lotNumber must be 6-12 digits.");
    }

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const lot = await prisma.lot.findUnique({ where: { lotNumber } });
    if (!lot) {
      throw new ApiV1Error(404, "LOT_NOT_FOUND", `Lot ${lotNumber} not found.`);
    }

    const result = await analyzeLotWithAi(
      {
        lotNumber: lot.lotNumber,
        year: lot.year,
        make: lot.make,
        model: lot.model,
        trim: lot.trim,
        damage: lot.damage,
        secondaryDamage: lot.secondaryDamage,
        condition: lot.condition,
        titleType: lot.titleType,
        odometerMiles: lot.odometerMiles,
        keysPresent: lot.keysPresent,
        currentBid: lot.currentBid,
        buyNow: lot.buyNow,
        retailValue: lot.retailValue,
        images: Array.isArray(lot.images)
          ? lot.images.filter((u): u is string => typeof u === "string")
          : [],
        extra:
          lot.extra && typeof lot.extra === "object" && !Array.isArray(lot.extra)
            ? (lot.extra as Record<string, unknown>)
            : null,
      },
      {
        bid: typeof body.bid === "number" ? body.bid : undefined,
        shipping: typeof body.shipping === "number" ? body.shipping : undefined,
        targetMarginPct:
          typeof body.targetMarginPct === "number" ? body.targetMarginPct : undefined,
        useVision: typeof body.useVision === "boolean" ? body.useVision : undefined,
      }
    );

    return { data: result };
  });
}
