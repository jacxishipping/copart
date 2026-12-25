import { prisma } from "@/lib/db";
import { corsPreflight, withApiV1 } from "@/lib/api-v1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return corsPreflight();
}

export function GET(req: Request) {
  return withApiV1(req, { scope: "read" }, async ({ url, principal }) => {
    const q = url.searchParams;
    const limitRaw = Number(q.get("limit"));
    const limit =
      Number.isFinite(limitRaw) && limitRaw >= 1
        ? Math.min(100, Math.trunc(limitRaw))
        : 30;
    const unsentOnly = q.get("unsentOnly") === "1";

    const alerts = await prisma.alert.findMany({
      where: {
        userId: principal!.userId,
        ...(unsentOnly ? { sentAt: null } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: limit,
    });

    return {
      data: alerts,
      meta: {
        total: alerts.length,
        unsent: alerts.filter((a) => !a.sentAt).length,
      },
    };
  });
}
