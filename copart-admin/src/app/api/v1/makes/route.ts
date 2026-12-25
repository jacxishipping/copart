import { prisma } from "@/lib/db";
import { corsPreflight, withApiV1 } from "@/lib/api-v1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return corsPreflight();
}

export function GET(req: Request) {
  return withApiV1(req, { scope: "read" }, async ({ url }) => {
    const search = (url.searchParams.get("q") ?? "").trim().toLowerCase();
    const groups = await prisma.lot.groupBy({
      by: ["make"],
      where: { make: { not: null } },
      _count: { _all: true },
      _avg: { currentBid: true },
    });

    let makes = groups
      .filter((g) => g.make !== null && g.make !== "")
      .map((g) => ({
        make: g.make as string,
        lotCount: g._count._all,
        avgCurrentBid:
          g._avg.currentBid !== null
            ? Math.round(g._avg.currentBid * 100) / 100
            : null,
      }));

    if (search) {
      makes = makes.filter((m) => m.make.toLowerCase().includes(search));
    }

    makes.sort((a, b) => b.lotCount - a.lotCount);
    return {
      data: makes,
      meta: { total: makes.length },
    };
  });
}
