import { prisma } from "@/lib/db";
import {
  ApiV1Error,
  corsPreflight,
  parsePagination,
  withApiV1,
} from "@/lib/api-v1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return corsPreflight();
}

export function GET(
  req: Request,
  ctx: { params: Promise<{ id: string }> }
) {
  return withApiV1(req, { scope: "read" }, async ({ url, principal }) => {
    const { id } = await ctx.params;
    const hook = await prisma.webhook.findFirst({
      where: { id, userId: principal!.userId },
      select: { id: true },
    });
    if (!hook) {
      throw new ApiV1Error(404, "WEBHOOK_NOT_FOUND", `Webhook ${id} not found.`);
    }

    const { page, perPage, skip } = parsePagination(url.searchParams, 30, 100);
    const [total, deliveries] = await Promise.all([
      prisma.webhookDelivery.count({ where: { webhookId: id } }),
      prisma.webhookDelivery.findMany({
        where: { webhookId: id },
        orderBy: { createdAt: "desc" },
        skip,
        take: perPage,
      }),
    ]);

    return {
      data: deliveries,
      meta: {
        webhookId: id,
        total,
        page,
        perPage,
        pages: Math.max(1, Math.ceil(total / perPage)),
      },
    };
  });
}
