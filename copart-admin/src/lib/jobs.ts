import "server-only";
import { prisma } from "./db";
import { enqueueBullJob, publishEvent } from "./redis";
export {
  MAX_REFRESH_LOTS,
  MAX_TARGET_YARDS,
  MAX_TARGET_STATES,
  MAX_JOB_SHARDS,
  parseRefreshLotNumbers,
  parseYardsFilter,
  parseStatesFilter,
  splitIntoShards,
} from "../../shared/jobs.mjs";
import { MAX_JOB_SHARDS, splitIntoShards } from "../../shared/jobs.mjs";

/**
 * Job names map to scraper subcommands. The worker executes these.
 * Keeping the allowlist here (not from user input) prevents arbitrary commands.
 */
export const JOB_DEFS = {
  catalog: {
    label: "Full catalog crawl",
    description: "Walk every sale yard and upsert all lots.",
    cmd: ["full", "--once"],
    timeoutMin: 240,
  },
  incremental: {
    label: "Incremental refresh",
    description: "Refresh recently-changed lots only.",
    cmd: ["incremental", "--once"],
    timeoutMin: 90,
  },
  enrich: {
    label: "Detail enrichment",
    description: "Fetch images, damage panels, and announcements per lot.",
    cmd: ["enrich", "--loop"],
    timeoutMin: 600,
  },
  refresh: {
    label: "On-demand lot refresh",
    description: "Live-fetch and enrich specific lot numbers on demand.",
    cmd: ["lot"],
    timeoutMin: 15,
  },
  sniper: {
    label: "Auction sniper & sold tracker",
    description: "Poll lots auctioning within [-3h, +90m] for live bid ticks, soldPrice, and auto-R2 archiving.",
    cmd: ["enrich", "--max-lots", "150"],
    timeoutMin: 30,
  },
} as const;

export type JobName = keyof typeof JOB_DEFS;

export function isJobName(v: string): v is JobName {
  return Object.prototype.hasOwnProperty.call(JOB_DEFS, v);
}

/** Serialise: one active run per job name. */
export async function hasActiveRun(jobName: string) {
  const n = await prisma.jobRun.count({
    where: { jobName, status: { in: ["queued", "running"] } },
  });
  return n > 0;
}

export async function enqueue(
  jobName: JobName,
  opts: {
    trigger?: string;
    startedBy?: string | null;
    config?: unknown;
    allowConcurrent?: boolean;
  } = {}
) {
  // Batch jobs are serialised one-at-a-time per name unless explicitly sharded;
  // on-demand `refresh` requests always queue independently.
  if (jobName !== "refresh" && !opts.allowConcurrent && (await hasActiveRun(jobName))) {
    throw new Error(`${jobName} is already queued or running.`);
  }
  const job = await prisma.job.upsert({
    where: { name: jobName },
    create: { name: jobName, enabled: false },
    update: {},
  });
  const run = await prisma.jobRun.create({
    data: {
      jobId: job.id,
      jobName,
      status: "queued",
      trigger: opts.trigger ?? "manual",
      startedBy: opts.startedBy ?? null,
      config: (opts.config ?? undefined) as never,
    },
  });
  // Push onto BullMQ for instant worker pickup when REDIS_URL is configured;
  // worker Postgres polling remains active as a durable fallback.
  void enqueueBullJob(run.id, jobName);
  void publishEvent("job.queued", { runId: run.id, jobName, trigger: run.trigger });
  return run;
}

/**
 * Split a catalog or incremental crawl into N parallel BullMQ yard shards
 * so multiple concurrent worker slots / containers crawl different yards simultaneously.
 */
export async function enqueueSharded(
  jobName: "catalog" | "incremental" | "enrich",
  opts: {
    shards: number;
    yards?: string[];
    states?: string[];
    maxYards?: number;
    maxLots?: number;
    skipExisting?: boolean;
    trigger?: string;
    startedBy?: string | null;
  }
) {
  const shardCount = Math.max(2, Math.min(MAX_JOB_SHARDS, Math.trunc(opts.shards)));

  if (jobName === "enrich") {
    const budget = Math.min(50_000, Math.max(shardCount, Math.trunc(opts.maxLots ?? 2000)));
    const unenriched = await prisma.lot.findMany({
      where: { detailEnriched: 0 },
      orderBy: [{ auctionDate: "asc" }, { scrapedAt: "desc" }],
      take: budget,
      select: { lotNumber: true },
    });
    if (unenriched.length === 0) {
      throw new Error("No un-enriched lots remaining in Postgres.");
    }
    const chunks = splitIntoShards(
      unenriched.map((r) => r.lotNumber),
      shardCount
    );
    const runs = [];
    for (let i = 0; i < chunks.length; i++) {
      const run = await enqueue("enrich", {
        trigger: opts.trigger ?? "manual",
        startedBy: opts.startedBy ?? null,
        allowConcurrent: true,
        config: {
          lotNumbers: chunks[i],
          maxLots: chunks[i].length,
          shardIndex: i + 1,
          shardTotal: chunks.length,
        },
      });
      runs.push(run);
    }
    return { runs, totalYards: unenriched.length, shards: chunks.length };
  }

  let targetYards: string[] = [];

  if (opts.yards && opts.yards.length > 0) {
    targetYards = [...new Set(opts.yards)];
  } else {
    const stateSet = opts.states?.length
      ? new Set(opts.states.map((s) => s.toUpperCase()))
      : null;
    const [sales, lotYards] = await Promise.all([
      prisma.sale.findMany({
        select: { yardNumber: true, state: true },
        where: { yardNumber: { not: null } },
      }),
      prisma.lot.groupBy({
        by: ["yard", "yardState"],
        where: { yard: { not: null } },
      }),
    ]);
    const yardSet = new Set<string>();
    for (const s of sales) {
      if (!s.yardNumber || !/^\d{1,6}$/.test(s.yardNumber.trim())) continue;
      if (stateSet && !stateSet.has((s.state ?? "").trim().toUpperCase())) continue;
      yardSet.add(s.yardNumber.trim());
    }
    for (const l of lotYards) {
      if (!l.yard || !/^\d{1,6}$/.test(l.yard.trim())) continue;
      if (stateSet && !stateSet.has((l.yardState ?? "").trim().toUpperCase())) continue;
      yardSet.add(l.yard.trim());
    }
    targetYards = [...yardSet].sort((a, b) => Number(a) - Number(b));
  }

  if (opts.maxYards && opts.maxYards > 0) {
    targetYards = targetYards.slice(0, opts.maxYards);
  }
  if (targetYards.length === 0) {
    throw new Error("No yards found to shard. Run one catalog crawl first or specify yards.");
  }

  const chunks = splitIntoShards(targetYards, shardCount);
  const runs = [];
  for (let i = 0; i < chunks.length; i++) {
    const run = await enqueue(jobName, {
      trigger: opts.trigger ?? "manual",
      startedBy: opts.startedBy ?? null,
      allowConcurrent: true,
      config: {
        yards: chunks[i],
        shardIndex: i + 1,
        shardTotal: chunks.length,
        ...(typeof opts.skipExisting === "boolean" ? { skipExisting: opts.skipExisting } : {}),
      },
    });
    runs.push(run);
  }
  return { runs, totalYards: targetYards.length, shards: chunks.length };
}

export async function cancelRun(id: string, by: string) {
  return prisma.jobRun.updateMany({
    where: { id, status: { in: ["queued", "running"] } },
    data: {
      status: "cancelled",
      finishedAt: new Date(),
      message: `Cancelled by ${by}`,
    },
  });
}

export async function recentRuns(limit = 25) {
  return prisma.jobRun.findMany({
    orderBy: { createdAt: "desc" },
    take: Math.min(limit, 100),
    select: {
      id: true,
      jobName: true,
      status: true,
      trigger: true,
      startedAt: true,
      finishedAt: true,
      exitCode: true,
      lotsSeen: true,
      lotsWritten: true,
      message: true,
      createdAt: true,
      user: { select: { email: true } },
    },
  });
}

/** Minimal 5-field cron matcher (min hour dom mon dow), UTC. */
export function cronMatches(expr: string, d = new Date()): boolean {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return false;

  const field = (spec: string, val: number, min: number, max: number) => {
    for (const piece of spec.split(",")) {
      const [range, stepRaw] = piece.split("/");
      const step = stepRaw ? Number(stepRaw) : 1;
      if (!Number.isFinite(step) || step < 1) return false;
      let lo = min;
      let hi = max;
      if (range !== "*") {
        const [a, b] = range.split("-");
        lo = Number(a);
        hi = b === undefined ? (stepRaw ? max : lo) : Number(b);
        if (!Number.isFinite(lo) || !Number.isFinite(hi)) return false;
      }
      if (val < lo || val > hi) continue;
      if ((val - lo) % step === 0) return true;
    }
    return false;
  };

  return (
    field(parts[0], d.getUTCMinutes(), 0, 59) &&
    field(parts[1], d.getUTCHours(), 0, 23) &&
    field(parts[2], d.getUTCDate(), 1, 31) &&
    field(parts[3], d.getUTCMonth() + 1, 1, 12) &&
    field(parts[4], d.getUTCDay(), 0, 6)
  );
}
