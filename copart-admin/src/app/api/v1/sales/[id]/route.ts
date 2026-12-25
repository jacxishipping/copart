import { prisma } from "@/lib/db";
import {
  ApiV1Error,
  corsPreflight,
  serializeSale,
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
  return withApiV1(req, { scope: "read" }, async () => {
    const { id } = await ctx.params;
    const sale = await prisma.sale.findUnique({
      where: { id },
      include: { _count: { select: { lots: true } } },
    });
    if (!sale) {
      throw new ApiV1Error(404, "SALE_NOT_FOUND", `Sale ${id} was not found.`);
    }
    return {
      data: serializeSale(sale as unknown as Record<string, unknown>),
    };
  });
}
