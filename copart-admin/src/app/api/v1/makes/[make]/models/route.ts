import { prisma } from "@/lib/db";
import { corsPreflight, withApiV1 } from "@/lib/api-v1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return corsPreflight();
}

export function GET(
  req: Request,
  ctx: { params: Promise<{ make: string }> }
) {
  return withApiV1(req, { scope: "read" }, async ({ url }) => {
    const { make: rawMake } = await ctx.params;
    const make = decodeURIComponent(rawMake).trim();
    const search = (url.searchParams.get("q") ?? "").trim().toLowerCase();

    const groups = await prisma.lot.groupBy({
      by: ["model"],
      where: {
        make: { equals: make, mode: "insensitive" },
        model: { not: null },
      },
      _count: { _all: true },
      _avg: { currentBid: true },
      _min: { year: true },
      _max: { year: true },
    });

    let models = groups
      .filter((g) => g.model !== null && g.model !== "")
      .map((g) => ({
        model: g.model as string,
        lotCount: g._count._all,
        avgCurrentBid:
          g._avg.currentBid !== null
            ? Math.round(g._avg.currentBid * 100) / 100
            : null,
        yearMin: g._min.year ?? null,
        yearMax: g._max.year ?? null,
      }));

    if (search) {
      models = models.filter((m) => m.model.toLowerCase().includes(search));
    }

    models.sort((a, b) => b.lotCount - a.lotCount);
    return {
      data: models,
      meta: { make, total: models.length },
    };
  });
}
