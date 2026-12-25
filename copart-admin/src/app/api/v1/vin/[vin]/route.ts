import { prisma } from "@/lib/db";
import {
  ApiV1Error,
  LOT_SUMMARY_SELECT,
  corsPreflight,
  serializeLotDetail,
  serializeLotSummary,
  withApiV1,
} from "@/lib/api-v1";
import { validateVinParam } from "@/lib/v1-validators";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return corsPreflight();
}

export function GET(
  req: Request,
  ctx: { params: Promise<{ vin: string }> }
) {
  return withApiV1(req, { scope: "read" }, async ({ url }) => {
    const { vin: rawVin } = await ctx.params;
    const parsed = validateVinParam(decodeURIComponent(rawVin));
    if (!parsed.ok) {
      throw new ApiV1Error(400, "INVALID_VIN", parsed.message);
    }

    const full = url.searchParams.get("fields") === "full";
    const where = parsed.isExact
      ? { vin: { equals: parsed.vin, mode: "insensitive" as const } }
      : { vin: { startsWith: parsed.vin, mode: "insensitive" as const } };

    const rows = full
      ? await prisma.lot.findMany({
          where,
          orderBy: [{ scrapedAt: { sort: "desc", nulls: "last" } }],
          take: 50,
        })
      : await prisma.lot.findMany({
          where,
          orderBy: [{ scrapedAt: { sort: "desc", nulls: "last" } }],
          take: 50,
          select: LOT_SUMMARY_SELECT,
        });

    return {
      data: rows.map((r) =>
        full
          ? serializeLotDetail(r as unknown as Record<string, unknown>)
          : serializeLotSummary(r as unknown as Record<string, unknown>)
      ),
      meta: {
        vin: parsed.vin,
        matchMode: parsed.isExact ? "exact" : "prefix",
        total: rows.length,
      },
    };
  });
}
