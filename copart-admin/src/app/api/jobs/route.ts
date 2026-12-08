import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireRole, audit, HttpError } from "@/lib/auth";
import {
  JOB_DEFS,
  enqueue,
  hasActiveRun,
  isJobName,
  recentRuns,
} from "@/lib/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await requireRole("viewer");
    const [runs, jobs] = await Promise.all([
      recentRuns(40),
      prisma.job.findMany({ orderBy: { name: "asc" } }),
    ]);
    return NextResponse.json({ runs, jobs });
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
    if (await hasActiveRun(name)) {
      return NextResponse.json(
        { error: `${JOB_DEFS[name].label} is already queued or running.` },
        { status: 409 }
      );
    }

    // Only pass through keys the job definition knows about.
    const cfg: Record<string, unknown> = {};
    if (body?.maxLots !== undefined) {
      const n = Number(body.maxLots);
      if (Number.isFinite(n) && n > 0) cfg.maxLots = Math.min(n, 500_000);
    }
    if (body?.maxYards !== undefined) {
      const n = Number(body.maxYards);
      if (Number.isFinite(n) && n > 0) cfg.maxYards = Math.min(n, 1_000);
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
