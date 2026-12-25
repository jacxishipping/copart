import { prisma } from "@/lib/db";
import { audit } from "@/lib/auth";
import {
  JOB_DEFS,
  enqueue,
  enqueueSharded,
  hasActiveRun,
  isJobName,
  parseRefreshLotNumbers,
  parseStatesFilter,
  parseYardsFilter,
  recentRuns,
} from "@/lib/jobs";
import { ApiV1Error, corsPreflight, withApiV1 } from "@/lib/api-v1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return corsPreflight();
}

export function GET(req: Request) {
  return withApiV1(req, { scope: "read" }, async ({ url }) => {
    const limitRaw = Number(url.searchParams.get("limit"));
    const limit =
      Number.isFinite(limitRaw) && limitRaw >= 1
        ? Math.min(100, Math.trunc(limitRaw))
        : 40;
    const [runs, schedules] = await Promise.all([
      recentRuns(limit),
      prisma.job.findMany({ orderBy: { name: "asc" } }),
    ]);

    return {
      data: {
        definitions: JOB_DEFS,
        schedules,
        runs,
      },
    };
  });
}

export function POST(req: Request) {
  return withApiV1(req, { scope: "jobs" }, async ({ principal }) => {
    const p = principal!;
    const body = await req.json().catch(() => ({}));
    const name = String(body?.job ?? "").trim();

    if (!isJobName(name)) {
      throw new ApiV1Error(
        400,
        "UNKNOWN_JOB",
        `job must be one of: ${Object.keys(JOB_DEFS).join(", ")}.`
      );
    }

    if (name !== "refresh" && (await hasActiveRun(name))) {
      throw new ApiV1Error(
        409,
        "JOB_ALREADY_ACTIVE",
        `${JOB_DEFS[name].label} is already queued or running.`
      );
    }

    const cfg: Record<string, unknown> = {};
    if (name === "refresh") {
      const parsed = parseRefreshLotNumbers(body?.lotNumbers);
      if (!parsed.ok) {
        throw new ApiV1Error(400, "INVALID_LOT_NUMBERS", parsed.error);
      }
      cfg.lotNumbers = parsed.lotNumbers;
    } else {
      if (body?.maxLots !== undefined) {
        const n = Number(body.maxLots);
        if (Number.isFinite(n) && n > 0) cfg.maxLots = Math.min(Math.trunc(n), 500_000);
      }
      if (body?.maxYards !== undefined) {
        const n = Number(body.maxYards);
        if (Number.isFinite(n) && n > 0) cfg.maxYards = Math.min(Math.trunc(n), 1_000);
      }
      if (Array.isArray(body?.yards) && body.yards.length) {
        const y = parseYardsFilter(body.yards);
        if (!y.ok) throw new ApiV1Error(400, "INVALID_YARDS", y.error);
        cfg.yards = y.yards;
      }
      if (Array.isArray(body?.states) && body.states.length) {
        const st = parseStatesFilter(body.states);
        if (!st.ok) throw new ApiV1Error(400, "INVALID_STATES", st.error);
        cfg.states = st.states;
      }
      if (typeof body?.skipExisting === "boolean") {
        cfg.skipExisting = body.skipExisting;
      }
    }

    const shardsRaw = Number(body?.shards);
    const shards =
      Number.isFinite(shardsRaw) && shardsRaw >= 2
        ? Math.min(16, Math.trunc(shardsRaw))
        : 1;

    if (shards >= 2 && (name === "catalog" || name === "incremental" || name === "enrich")) {
      const sharded = await enqueueSharded(name, {
        shards,
        yards: cfg.yards as string[] | undefined,
        states: cfg.states as string[] | undefined,
        maxYards: cfg.maxYards as number | undefined,
        maxLots: cfg.maxLots as number | undefined,
        skipExisting: cfg.skipExisting as boolean | undefined,
        trigger: "api",
        startedBy: p.userId,
      });
      await audit(
        { userId: p.userId, email: p.email, role: p.role, sessionId: p.apiKeyId ?? "session" },
        "api.job.start.sharded",
        name,
        { ...cfg, shards: sharded.shards, totalYards: sharded.totalYards }
      );
      return {
        status: 202,
        data: {
          sharded: true,
          shards: sharded.shards,
          totalYards: sharded.totalYards,
          runs: sharded.runs.map((r) => ({ ...r, pollUrl: `/api/v1/jobs/${r.id}` })),
        },
      };
    }

    const run = await enqueue(name, {
      trigger: "api",
      startedBy: p.userId,
      config: cfg,
    });
    await audit(
      { userId: p.userId, email: p.email, role: p.role, sessionId: p.apiKeyId ?? "session" },
      "api.job.start",
      name,
      cfg
    );

    return {
      status: 202,
      data: {
        ...run,
        pollUrl: `/api/v1/jobs/${run.id}`,
      },
    };
  });
}
