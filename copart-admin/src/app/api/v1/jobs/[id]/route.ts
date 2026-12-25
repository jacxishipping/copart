import { prisma } from "@/lib/db";
import { audit } from "@/lib/auth";
import { cancelRun } from "@/lib/jobs";
import { ApiV1Error, corsPreflight, withApiV1 } from "@/lib/api-v1";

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
    const run = await prisma.jobRun.findUnique({
      where: { id },
      include: { user: { select: { email: true } } },
    });
    if (!run) {
      throw new ApiV1Error(404, "JOB_RUN_NOT_FOUND", `Job run ${id} was not found.`);
    }
    return { data: run };
  });
}

export function DELETE(
  req: Request,
  ctx: { params: Promise<{ id: string }> }
) {
  return withApiV1(req, { scope: "jobs" }, async ({ principal }) => {
    const p = principal!;
    const { id } = await ctx.params;
    const res = await cancelRun(id, p.email);
    if (res.count === 0) {
      throw new ApiV1Error(
        409,
        "NOT_CANCELLABLE",
        `Job run ${id} is not queued or running.`
      );
    }
    await audit(
      { userId: p.userId, email: p.email, role: p.role, sessionId: p.apiKeyId ?? "session" },
      "api.job.cancel",
      id
    );
    return { data: { cancelled: true, id } };
  });
}
