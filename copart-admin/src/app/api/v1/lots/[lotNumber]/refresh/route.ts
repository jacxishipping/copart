import { audit } from "@/lib/auth";
import { enqueue } from "@/lib/jobs";
import { isValidLotNumber } from "@/lib/lot-query";
import { ApiV1Error, corsPreflight, withApiV1 } from "@/lib/api-v1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return corsPreflight();
}

export function POST(
  req: Request,
  ctx: { params: Promise<{ lotNumber: string }> }
) {
  return withApiV1(req, { scope: "jobs" }, async ({ principal }) => {
    const { lotNumber } = await ctx.params;
    const clean = lotNumber.trim();
    if (!isValidLotNumber(clean)) {
      throw new ApiV1Error(
        400,
        "INVALID_LOT_NUMBER",
        "Lot number must be 5-12 numeric digits."
      );
    }

    const run = await enqueue("refresh", {
      trigger: "api",
      startedBy: principal?.userId ?? null,
      config: { lotNumbers: [clean] },
    });

    if (principal) {
      await audit(
        {
          userId: principal.userId,
          email: principal.email,
          role: principal.role,
          sessionId: principal.apiKeyId ?? "session",
        },
        "api.lot.refresh",
        clean,
        { runId: run.id }
      );
    }

    return {
      status: 202,
      data: {
        runId: run.id,
        jobName: run.jobName,
        status: run.status,
        lotNumber: clean,
        pollUrl: `/api/v1/jobs/${run.id}`,
        createdAt: run.createdAt,
      },
    };
  });
}
