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
      select: { lotNumber: true, make: true, model: true, year: true },
    });
    if (!lot) {
      throw new ApiV1Error(404, "LOT_NOT_FOUND", `Lot ${lotNumber} was not found.`);
    }

    const limitRaw = Number(url.searchParams.get("limit"));
    const take =
      Number.isFinite(limitRaw) && limitRaw >= 1
        ? Math.min(50, Math.trunc(limitRaw))
        : 10;

    if (!lot.make || !lot.model) {
      return {
        data: [],
        meta: { lotNumber, total: 0, limit: take },
      };
    }

    const yearBand = computeYearBand(lot.year, 2);
    const where: Record<string, unknown> = {
      lotNumber: { not: lotNumber },
      make: { equals: lot.make, mode: "insensitive" },
      model: { equals: lot.model, mode: "insensitive" },
      ...(yearBand ? { year: yearBand } : {}),
    };

    const rows = await prisma.lot.findMany({
      where: where as never,
      orderBy: [{ scrapedAt: { sort: "desc", nulls: "last" } }],
      take,
      select: LOT_SUMMARY_SELECT,
    });

    return {
      data: rows.map((r) => serializeLotSummary(r as unknown as Record<string, unknown>)),
      meta: {
        lotNumber,
        make: lot.make,
        model: lot.model,
        yearBand,
        total: rows.length,
        limit: take,
      },
    };
  });
}
