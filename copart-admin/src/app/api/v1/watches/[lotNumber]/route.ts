import { prisma } from "@/lib/db";
import { audit } from "@/lib/auth";
import { ApiV1Error, corsPreflight, withApiV1 } from "@/lib/api-v1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return corsPreflight();
}

export function DELETE(
  req: Request,
  ctx: { params: Promise<{ lotNumber: string }> }
) {
  return withApiV1(req, { scope: "write" }, async ({ principal }) => {
    const p = principal!;
    const { lotNumber } = await ctx.params;
    const res = await prisma.watch.deleteMany({
      where: { userId: p.userId, lotNumber },
    });
    if (res.count === 0) {
      throw new ApiV1Error(404, "WATCH_NOT_FOUND", `Watch for lot ${lotNumber} not found.`);
    }
    await audit(
      { userId: p.userId, email: p.email, role: p.role, sessionId: p.apiKeyId ?? "session" },
      "api.watch.delete",
      lotNumber
    );
    return { data: { deleted: true, lotNumber } };
  });
}
