import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireRole, audit, HttpError } from "@/lib/auth";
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

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await requireRole("viewer");
    const [runs, jobs, hb] = await Promise.all([
      recentRuns(40),
      prisma.job.findMany({ orderBy: { name: "asc" } }),
      prisma.workerHeartbeat.findUnique({ where: { id: "default" } }).catch(() => null),
    ]);
    const workerOnline =
      Boolean(hb) && Date.now() - hb!.lastSeenAt.getTime() < 60_000;
    return NextResponse.json({
      runs,
      jobs,
      worker: hb
        ? {
            online: workerOnline,
            status: workerOnline ? hb.status : "offline",
            currentJobName: workerOnline ? hb.currentJobName : null,
            currentRunId: workerOnline ? hb.currentRunId : null,
            hostname: hb.hostname,
            lastSeenAt: hb.lastSeenAt,
          }
        : { online: false, status: "offline", lastSeenAt: null },
    });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "error" },
      { status }
    );
  }
}

export async function POST(req: Request) {
  try {
    const p = await requireRole("operator");
    const body = await req.json().catch(() => ({}));
    const name = String(body?.job ?? "");

    if (!isJobName(name)) {
      return NextResponse.json({ error: "Unknown job" }, { status: 400 });
    }
    if (name !== "refresh" && (await hasActiveRun(name))) {
      return NextResponse.json(
        { error: `${JOB_DEFS[name].label} is already queued or running.` },
        { status: 409 }
      );
    }

    // Only pass through keys the job definition knows about.
    const cfg: Record<string, unknown> = {};
    if (name === "refresh") {
      const parsed = parseRefreshLotNumbers(body?.lotNumbers);
      if (!parsed.ok) {
        return NextResponse.json({ error: parsed.error }, { status: 400 });
      }
      cfg.lotNumbers = parsed.lotNumbers;
    } else {
      if (body?.maxLots !== undefined) {
        const n = Number(body.maxLots);
        if (Number.isFinite(n) && n > 0) cfg.maxLots = Math.min(n, 500_000);
      }
      if (body?.maxYards !== undefined) {
        const n = Number(body.maxYards);
        if (Number.isFinite(n) && n > 0) cfg.maxYards = Math.min(n, 1_000);
      }
      if (Array.isArray(body?.yards) && body.yards.length) {
        const y = parseYardsFilter(body.yards);
        if (!y.ok) return NextResponse.json({ error: y.error }, { status: 400 });
        cfg.yards = y.yards;
      }
      if (Array.isArray(body?.states) && body.states.length) {
        const st = parseStatesFilter(body.states);
        if (!st.ok) return NextResponse.json({ error: st.error }, { status: 400 });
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
        trigger: "manual",
        startedBy: p.userId,
      });
      await audit(p, "job.start.sharded", name, { ...cfg, shards: sharded.shards, totalYards: sharded.totalYards });
      return NextResponse.json(
        { run: sharded.runs[0], runs: sharded.runs, shards: sharded.shards, totalYards: sharded.totalYards },
        { status: 202 }
      );
    }

    const run = await enqueue(name, {
      trigger: "manual",
      startedBy: p.userId,
      config: cfg,
    });
    await audit(p, "job.start", name, cfg);

    return NextResponse.json({ run }, { status: 202 });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 400;
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "error" },
      { status }
    );
  }
}
