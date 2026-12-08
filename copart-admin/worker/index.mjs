#!/usr/bin/env node
/**
 * Job worker.
 *
 *   node worker/index.mjs
 *
 * Claims queued JobRun rows from Postgres, executes the matching scraper
 * subcommand against a Browserless CDP endpoint, and streams logs back.
 *
 * This is the piece Vercel cannot run: it needs a long-lived process and a
 * Chromium host. Deploy it on the VPS, in Docker, or on Fly alongside the
 * panel, pointed at the same DATABASE_URL.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

const POLL_MS = Number(process.env.WORKER_POLL_MS ?? 4000);
const PYTHON = process.env.SCRAPER_PYTHON ?? "python3";
const SCRAPER_DIR = process.env.SCRAPER_DIR ?? "../copart-scraper";
const BROWSERLESS = process.env.BROWSERLESS_URL ?? "";
const LOG_TAIL = 60_000;

/**
 * Allowlist: job name -> argv. Never build argv from user input.
 * `config` only supplies bounded numeric flags.
 */
const JOBS = {
  catalog: (cfg) => {
    const a = ["-m", "copart", "full"];
    if (cfg?.maxYards) a.push("--max-yards", String(cfg.maxYards));
    else a.push("--once");
    return a;
  },
  incremental: (cfg) => {
    const a = ["-m", "copart", "incremental", "--once"];
    if (cfg?.maxYards) a.push("--max-yards", String(cfg.maxYards));
    return a;
  },
  enrich: (cfg) => {
    const a = ["-m", "copart", "enrich"];
    if (cfg?.maxLots) a.push("--max-lots", String(cfg.maxLots));
    if (!cfg?.maxLots) a.push("--loop");
    return a;
  },
};

const TIMEOUT_MIN = { catalog: 240, incremental: 90, enrich: 600 };

function ts() {
  return new Date().toISOString().replace("T", " ").slice(0, 19);
}

function appendLog(runId, chunk, buffer) {
  buffer.text += chunk;
  if (buffer.text.length > LOG_TAIL) {
    buffer.text = buffer.text.slice(-LOG_TAIL);
  }
  buffer.dirty = true;
}

/** Persist log at most once per second so we do not hammer the DB. */
async function flushLoop(runId, buffer) {
  while (buffer.alive) {
    await new Promise((r) => setTimeout(r, 1000));
    if (!buffer.dirty) continue;
    buffer.dirty = false;
    try {
      await prisma.jobRun.update({
        where: { id: runId },
        data: { log: buffer.text },
      });
    } catch {
      /* transient DB error: keep going, next tick retries */
    }
  }
  try {
    await prisma.jobRun.update({
      where: { id: runId },
      data: { log: buffer.text },
    });
  } catch {}
}

/** Counts lines like "lots 1200/3456" to report progress. */
function parseProgress(text) {
  const m = [...text.matchAll(/lots\s+(\d+)\s*\/\s*(\d+)/gi)].pop();
  if (!m) return {};
  return { lotsWritten: Number(m[1]), lotsSeen: Number(m[2]) };
}

async function runOne(run) {
  const jobName = run.jobName;
  const build = JOBS[jobName];
  if (!build) {
    await prisma.jobRun.update({
      where: { id: run.id },
      data: {
        status: "failed",
        finishedAt: new Date(),
        message: `Unknown job: ${jobName}`,
      },
    });
    return;
  }

  const scraperDir = path.resolve(SCRAPER_DIR);
  if (!existsSync(scraperDir)) {
    await prisma.jobRun.update({
      where: { id: run.id },
      data: {
        status: "failed",
        finishedAt: new Date(),
        message: `Scraper directory not found: ${scraperDir}`,
      },
    });
    return;
  }

  const argv = build(run.config ?? {});
  const env = {
    ...process.env,
    // The scraper honours these for headless/CDP mode.
    BROWSERLESS_URL: BROWSERLESS || process.env.BROWSERLESS_URL || "",
    PYTHONUNBUFFERED: "1",
  };

  await prisma.jobRun.update({
    where: { id: run.id },
    data: {
      status: "running",
      startedAt: new Date(),
      message: null,
      log: `${ts()} starting: ${PYTHON} ${argv.join(" ")}\n`,
    },
  });

  console.log(`[${ts()}] run ${run.id} -> ${PYTHON} ${argv.join(" ")}`);

  const child = spawn(PYTHON, argv, {
    cwd: scraperDir,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const buffer = { text: `${ts()} starting: ${PYTHON} ${argv.join(" ")}\n`, dirty: false, alive: true };
  const flush = flushLoop(run.id, buffer);

  child.stdout.on("data", (d) => appendLog(run.id, d.toString(), buffer));
  child.stderr.on("data", (d) => appendLog(run.id, d.toString(), buffer));

  const timeoutMs = (TIMEOUT_MIN[jobName] ?? 120) * 60_000;
  let killedByTimeout = false;
  const timer = setTimeout(() => {
    killedByTimeout = true;
    buffer.text += `\n${ts()} TIMEOUT after ${TIMEOUT_MIN[jobName]}m — terminating\n`;
    child.kill("SIGTERM");
    setTimeout(() => child.kill("SIGKILL"), 15_000);
  }, timeoutMs);

  const code = await new Promise((resolve) => {
    child.on("close", resolve);
    child.on("error", (e) => {
      buffer.text += `\n${ts()} spawn error: ${e.message}\n`;
      resolve(-1);
    });
  });

  clearTimeout(timer);
  buffer.alive = false;
  await flush;

  await prisma.jobRun.update({
    where: { id: run.id },
    data: {
      status: killedByTimeout ? "failed" : code === 0 ? "success" : "failed",
      finishedAt: new Date(),
      exitCode: code,
      message: killedByTimeout
        ? `Timed out after ${TIMEOUT_MIN[jobName]} minutes.`
        : code === 0
          ? "Completed."
          : `Exited with code ${code}.`,
      ...parseProgress(buffer.text),
      log: buffer.text,
    },
  });

  await prisma.job.updateMany({
    where: { name: jobName },
    data: { lastRunAt: new Date() },
  });

  console.log(`[${ts()}] run ${run.id} finished code=${code}`);
}

async function claim() {
  // Recover runs whose worker died mid-flight.
  const stale = await prisma.jobRun.findMany({
    where: {
      status: "running",
      startedAt: { lt: new Date(Date.now() - 12 * 3600_000) },
    },
    select: { id: true },
  });
  for (const s of stale) {
    await prisma.jobRun.update({
      where: { id: s.id },
      data: {
        status: "failed",
        finishedAt: new Date(),
        message: "Abandoned: worker restarted or died.",
      },
    });
  }

  const next = await prisma.jobRun.findFirst({
    where: { status: "queued" },
    orderBy: { createdAt: "asc" },
  });
  if (!next) return false;
  await runOne(next);
  return true;
}

async function main() {
  console.log(`[${ts()}] worker up`);
  console.log(`  scraper dir : ${path.resolve(SCRAPER_DIR)}`);
  console.log(`  browserless : ${BROWSERLESS || "(not set — using local Chrome)"}`);
  console.log(`  poll        : ${POLL_MS}ms`);

  let stopping = false;
  const stop = () => {
    stopping = true;
    console.log(`[${ts()}] draining…`);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);

  while (!stopping) {
    try {
      const did = await claim();
      if (!did) await new Promise((r) => setTimeout(r, POLL_MS));
    } catch (e) {
      console.error(`[${ts()}] claim error:`, e.message);
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
  }

  await prisma.$disconnect();
  process.exit(0);
}

main().catch(async (e) => {
  console.error("worker crashed:", e);
  await prisma.$disconnect();
  process.exit(1);
});
