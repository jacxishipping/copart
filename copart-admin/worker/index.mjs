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
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { buildJobArgv, JOB_TIMEOUT_MIN } from "../shared/jobs.mjs";
import { deliverWithRetry } from "../shared/notify.mjs";
import {
  getRedisUrl,
  invalidateCatalogCaches,
  publishEvent,
  startBullWorker,
} from "../shared/redis.mjs";
import {
  backfillMeiliIfEmpty,
  getMeiliConfig,
  syncLotsToMeilisearch,
} from "../shared/meilisearch.mjs";
import { archiveLotIfNeeded } from "../shared/r2.mjs";

const prisma = new PrismaClient();

const POLL_MS = Number(process.env.WORKER_POLL_MS ?? 4000);
const PYTHON = process.env.SCRAPER_PYTHON ?? "python3";
const SCRAPER_DIR = process.env.SCRAPER_DIR ?? "../copart-scraper";
const BROWSERLESS = process.env.BROWSERLESS_URL ?? "";
const LOG_TAIL = 60_000;

const TIMEOUT_MIN = JOB_TIMEOUT_MIN;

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
  // Targeted sync (post-job): "lots: 37 (since 2026-...)". This is the honest
  // number for what the run actually touched, so prefer it.
  const sync = [...text.matchAll(/lots:\s*(\d+)\s*\(since/gi)].pop();
  if (sync) {
    const n = Number(sync[1]);
    return { lotsWritten: n, lotsSeen: n };
  }

  // Full import progress: "lots 12345/462756" (last one wins).
  const imp = [...text.matchAll(/lots\s+(\d+)\s*\/\s*(\d+)/gi)].pop();
  if (imp) return { lotsWritten: Number(imp[1]), lotsSeen: Number(imp[2]) };

  // Scraper summary (JSON on stdout). lots_total is the size of the catalog,
  // NOT what this run changed, so never present it as rows written.
  const j = [...text.matchAll(/\{[\s\S]*?\}/g)]
    .map((m) => {
      try {
        return JSON.parse(m[0]);
      } catch {
        return null;
      }
    })
    .filter((o) => o && ("lots_total" in o || "lots_written" in o))
    .pop();
  if (j) {
    const seen = Number(j.lots_total ?? j.lots_written ?? 0);
    if (Number.isFinite(seen)) {
      return { lotsSeen: seen, lotsWritten: 0 };
    }
  }
  return {};
}

/**
 * Settings are stored in Postgres but the scraper only reads config.json and
 * BROWSERLESS_URL. Without this the settings UI was decorative: writes landed
 * in a table nothing read. Materialise a per-run config so they take effect.
 */
const SETTING_KEYS = [
  "browserlessUrl",
  "proxyUrl",
  "proxyPool",
  "requestDelayMin",
  "requestDelayMax",
  "maxLotWorkers",
  "enrichWorkers",
  "enrichMaxLots",
  "imageDownload",
  "skipExistingLots",
];

async function readSettings() {
  const rows = await prisma.setting.findMany({
    where: { key: { in: SETTING_KEYS } },
  });
  const out = {};
  for (const r of rows) out[r.key] = r.value;
  return out;
}

function normalizeProxyLine(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  if (/^[a-z0-9+.-]+:\/\//i.test(s)) return s;
  const parts = s.split(":");
  if (parts.length === 4 && /^\d{1,5}$/.test(parts[1])) {
    return `http://${encodeURIComponent(parts[2])}:${encodeURIComponent(parts[3])}@${parts[0]}:${parts[1]}`;
  }
  return s;
}

/** Build a config.json for this run by overlaying DB settings on the base file. */
function writeRunConfig(scraperDir, settings, runId = "default", shardIndex = 0) {
  const basePath = path.join(scraperDir, "config.json");
  let base = {};
  try {
    base = JSON.parse(readFileSync(basePath, "utf8"));
  } catch {
    // Missing or malformed base config: start from the scraper's own defaults.
    base = {};
  }

  if (typeof settings.proxyUrl === "string") {
    base.proxy_server = normalizeProxyLine(settings.proxyUrl) || null;
  }
  let poolList = [];
  if (typeof settings.proxyPool === "string" && settings.proxyPool.trim()) {
    poolList = settings.proxyPool
      .split(/[\r\n,]+/)
      .map(normalizeProxyLine)
      .filter(Boolean);
  } else if (Array.isArray(settings.proxyPool) && settings.proxyPool.length) {
    poolList = settings.proxyPool.map(normalizeProxyLine).filter(Boolean);
  } else if (process.env.PROXY_POOL) {
    poolList = process.env.PROXY_POOL
      .split(/[\r\n,]+/)
      .map(normalizeProxyLine)
      .filter(Boolean);
  }
  if (poolList.length > 0) {
    // Offset pool per shard so concurrent BullMQ shards start on different proxy IPs.
    const offset = shardIndex > 1 ? (shardIndex - 1) % poolList.length : 0;
    base.proxy_pool = [...poolList.slice(offset), ...poolList.slice(0, offset)];
  } else if (typeof settings.proxyPool === "string" || Array.isArray(settings.proxyPool)) {
    base.proxy_pool = [];
  }
  const dMin = Number(settings.requestDelayMin);
  const dMax = Number(settings.requestDelayMax);
  if (Number.isFinite(dMin) && Number.isFinite(dMax) && dMax >= dMin && dMax > 0) {
    base.request_delay_s = [dMin, dMax];
  }
  const mlw = Number(settings.maxLotWorkers);
  if (Number.isFinite(mlw) && mlw > 0) base.max_lot_workers = Math.min(mlw, 32);
  const ew = Number(settings.enrichWorkers);
  if (Number.isFinite(ew) && ew > 0) base.enrich_workers = Math.min(ew, 32);
  const eml = Number(settings.enrichMaxLots);
  if (Number.isFinite(eml) && eml > 0) base.enrich_max_lots = Math.min(eml, 500000);
  if (typeof settings.imageDownload === "boolean") {
    base.image_dl = settings.imageDownload;
  }
  if (typeof settings.skipExistingLots === "boolean") {
    base.skip_existing_lots = settings.skipExistingLots;
  }

  const dir = path.join(scraperDir, "data", "run-configs");
  mkdirSync(dir, { recursive: true });
  const safeId = String(runId || "default").replace(/[^a-zA-Z0-9_-]/g, "");
  const outPath = path.join(dir, `config-${safeId}.json`);
  writeFileSync(outPath, JSON.stringify(base, null, 2), "utf8");
  return outPath;
}

async function runOne(run) {
  const jobName = run.jobName;
  const argv = buildJobArgv(jobName, run.config ?? {});
  if (!argv) {
    await prisma.jobRun.update({
      where: { id: run.id },
      data: {
        status: "failed",
        finishedAt: new Date(),
        message: `Invalid job or config: ${jobName}`,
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

  // Settings are per-run, so the config file is regenerated each time.
  let configPath = null;
  // Declared outside the try so the BROWSERLESS_URL fallback below can read it
  // even when the config write fails: a failed write should not also stop the
  // saved browser endpoint from applying.
  let settings = {};
  try {
    settings = await readSettings();
    const shardIdx = Number(run.config?.shardIndex ?? 0);
    configPath = writeRunConfig(scraperDir, settings, run.id, shardIdx);
  } catch (e) {
    console.error(`[${ts()}] could not build run config:`, e.message);
  }

  if (configPath) {
    // `--config` is an option of the scraper's own parser, which starts after
    // the module name. Putting it first makes the Python interpreter claim it:
    // "unknown option --config" and an immediate exit code 2.
    const at = argv.indexOf("copart");
    if (at >= 0) argv.splice(at + 1, 0, "--config", configPath);
    else argv.unshift("--config", configPath);
  }

  const isSharded = Number(run.config?.shardTotal ?? 0) > 1;
  const shardDbPath = isSharded
    ? path.join(os.tmpdir(), `copart-shard-${run.id}.db`)
    : null;

  // For catalog crawls when skipExistingLots is active, export known lot numbers
  // (and yards) from Postgres so ephemeral worker disks & shards never re-fetch
  // already-stored lots. Enrichment and on-demand refresh jobs are unaffected.
  let knownLotsFile = null;
  const effectiveSkipExisting =
    run.config?.skipExisting !== undefined
      ? Boolean(run.config.skipExisting)
      : typeof settings.skipExistingLots === "boolean"
        ? settings.skipExistingLots
        : true;
  if (jobName === "catalog" && effectiveSkipExisting) {
    try {
      const targetYards =
        Array.isArray(run.config?.yards) && run.config.yards.length
          ? run.config.yards.map((y) => String(y).trim()).filter(Boolean)
          : null;
      const existing = await prisma.lot.findMany({
        where: targetYards ? { yard: { in: targetYards } } : undefined,
        select: { lotNumber: true, yard: true },
      });
      if (existing.length > 0) {
        knownLotsFile = path.join(os.tmpdir(), `copart-known-${run.id}.txt`);
        const lines = existing.map((r) => `${r.lotNumber}\t${r.yard ?? ""}`).join("\n") + "\n";
        writeFileSync(knownLotsFile, lines, "utf8");
        console.log(`[${ts()}] run ${run.id}: exported ${existing.length} known lots for skip-existing`);
      }
    } catch (e) {
      console.warn(`[${ts()}] known lots export skipped:`, e.message);
    }
  }

  let enrichLotsFile = null;
  /** @type {Map<string, { currentBid: number | null; soldPrice: number | null }>} */
  const sniperBefore = new Map();

  if (jobName === "enrich") {
    try {
      const explicit = Array.isArray(run.config?.lotNumbers)
        ? run.config.lotNumbers.map((x) => String(x).trim()).filter(Boolean)
        : [];
      let targetLns = explicit;
      if (!targetLns.length) {
        const cap = Math.min(
          50_000,
          Math.max(50, Number(run.config?.maxLots ?? settings.enrichMaxLots ?? 2000) || 2000)
        );
        const rows = await prisma.lot.findMany({
          where: { detailEnriched: 0 },
          orderBy: [{ auctionDate: "asc" }, { scrapedAt: "desc" }],
          take: cap,
          select: { lotNumber: true },
        });
        targetLns = rows.map((r) => r.lotNumber);
      }
      if (targetLns.length > 0) {
        enrichLotsFile = path.join(os.tmpdir(), `copart-enrich-${run.id}.txt`);
        writeFileSync(enrichLotsFile, targetLns.join("\n") + "\n", "utf8");
        console.log(`[${ts()}] run ${run.id}: exported ${targetLns.length} un-enriched lots from Postgres`);
      }
    } catch (e) {
      console.warn(`[${ts()}] enrich lots export skipped:`, e.message);
    }
  } else if (jobName === "sniper") {
    try {
      const cap = Math.min(500, Math.max(10, Number(run.config?.maxLots ?? 150) || 150));
      const now = Date.now();
      const fromIso = new Date(now - 3 * 3600_000).toISOString().slice(0, 16);
      const toIso = new Date(now + 90 * 60_000).toISOString().slice(0, 16);
      const [windowLots, watchedLots] = await Promise.all([
        prisma.lot.findMany({
          where: {
            soldPrice: null,
            auctionDate: { gte: fromIso, lte: toIso },
          },
          orderBy: { auctionDate: "asc" },
          take: cap,
          select: { lotNumber: true, currentBid: true, soldPrice: true },
        }),
        prisma.watch.findMany({
          take: 50,
          select: {
            lot: { select: { lotNumber: true, currentBid: true, soldPrice: true } },
          },
        }),
      ]);
      const targetLns = [];
      for (const r of [...windowLots, ...watchedLots.map((w) => w.lot)]) {
        if (!r || !r.lotNumber || sniperBefore.has(r.lotNumber)) continue;
        sniperBefore.set(r.lotNumber, { currentBid: r.currentBid, soldPrice: r.soldPrice });
        targetLns.push(r.lotNumber);
        if (targetLns.length >= cap) break;
      }
      if (targetLns.length > 0) {
        enrichLotsFile = path.join(os.tmpdir(), `copart-sniper-${run.id}.txt`);
        writeFileSync(enrichLotsFile, targetLns.join("\n") + "\n", "utf8");
        console.log(`[${ts()}] run ${run.id}: sniper targeting ${targetLns.length} auction/watched lots`);
      }
    } catch (e) {
      console.warn(`[${ts()}] sniper target export failed:`, e.message);
    }
  }

  // A URL saved in Settings outranks the container env var: the whole point of
  // the field is to change browser endpoint without redeploying. Blank falls
  // back to the env var so an empty save does not disable scraping.
  const savedBrowserless = String(settings?.browserlessUrl ?? "").trim();
  const env = {
    ...process.env,
    // The scraper honours these for headless/CDP mode.
    BROWSERLESS_URL:
      savedBrowserless || BROWSERLESS || process.env.BROWSERLESS_URL || "",
    ...(shardDbPath ? { COPART_DB_PATH: shardDbPath } : {}),
    ...(knownLotsFile ? { COPART_KNOWN_LOTS_FILE: knownLotsFile } : {}),
    ...(enrichLotsFile ? { COPART_ENRICH_LOTS_FILE: enrichLotsFile } : {}),
    PYTHONUNBUFFERED: "1",
  };

  // Keep the local object in step with the DB: syncToPostgres() reads
  // run.startedAt to decide what to sync, and a null here silently degraded
  // the targeted sync into a full 462k-lot re-import.
  const startedAt = new Date();
  await prisma.jobRun.update({
    where: { id: run.id },
    data: {
      status: "running",
      startedAt,
      message: null,
      log: `${ts()} starting: ${PYTHON} ${argv.join(" ")}\n`,
    },
  });
  run.startedAt = startedAt;

  console.log(`[${ts()}] run ${run.id} -> ${PYTHON} ${argv.join(" ")}`);

  const child = spawn(PYTHON, argv, {
    cwd: scraperDir,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const buffer = { text: `${ts()} starting: ${PYTHON} ${argv.join(" ")}\n`, dirty: false, alive: true };
  const flush = flushLoop(run.id, buffer);

  child.stdout.on("data", (d) => {
    const s = d.toString();
    appendLog(run.id, s, buffer);
    void publishEvent("job.log", { runId: run.id, jobName, chunk: s.slice(0, 4000) });
  });
  child.stderr.on("data", (d) => {
    const s = d.toString();
    appendLog(run.id, s, buffer);
    void publishEvent("job.log", { runId: run.id, jobName, chunk: s.slice(0, 4000) });
  });
  void publishEvent("job.started", { runId: run.id, jobName, startedAt: startedAt.toISOString() });

  const timeoutMs = (TIMEOUT_MIN[jobName] ?? 120) * 60_000;
  let killedByTimeout = false;
  const timer = setTimeout(() => {
    killedByTimeout = true;
    buffer.text += `\n${ts()} TIMEOUT after ${TIMEOUT_MIN[jobName]}m — terminating\n`;
    child.kill("SIGTERM");
    setTimeout(() => child.kill("SIGKILL"), 15_000);
  }, timeoutMs);

  // Long jobs (enrich runs for hours under --loop) only push to Postgres when
  // they exit, so progress was invisible in the panel until the very end and a
  // crash would lose it. Sync incrementally while the child is alive.
  //
  // The window is rolled forward after each successful sync. syncToPostgres
  // otherwise derives `--since` from run.startedAt, so every interval would
  // re-scan the whole run: cheap for the first few minutes, but by the end of a
  // multi-hour run each sync would take longer than the interval between them
  // and they would pile up. A watermark keeps each sync proportional to the new
  // rows while still re-upserting a boundary overlap (the import is idempotent).
  const syncEveryMs = Number(process.env.SYNC_EVERY_MS ?? 45_000);
  let syncWatermark = null;
  const partialSync = syncEveryMs > 0
    ? setInterval(() => {
        if (!buffer.alive) return;
        const from = syncWatermark;
        syncToPostgres(run, scraperDir, buffer, from, shardDbPath)
          .then((ok) => {
            // Only advance on success, so a failed sync is retried over a wider
            // window instead of silently dropping a slice of rows.
            if (ok) {
              const prevMark = syncWatermark || run.startedAt?.toISOString() || null;
              syncWatermark = new Date(Date.now() - 2 * 60_000).toISOString();
              if (getMeiliConfig() && prevMark) {
                void syncLotsToMeilisearch(prisma, { since: prevMark }).catch(() => {});
              }
            }
          })
          .catch((e) => {
            appendLog(run.id, `\n${ts()} periodic sync failed: ${e.message}\n`, buffer);
          });
      }, syncEveryMs)
    : null;

  const code = await new Promise((resolve) => {
    child.on("close", resolve);
    child.on("error", (e) => {
      buffer.text += `\n${ts()} spawn error: ${e.message}\n`;
      resolve(-1);
    });
  });

  clearTimeout(timer);
  if (partialSync) clearInterval(partialSync);
  buffer.alive = false;
  await flush;
  if (knownLotsFile) {
    try {
      rmSync(knownLotsFile, { force: true });
    } catch {
      /* best-effort cleanup */
    }
  }
  if (enrichLotsFile) {
    try {
      rmSync(enrichLotsFile, { force: true });
    } catch {
      /* best-effort cleanup */
    }
  }

  // The scraper persists to its own SQLite file; Postgres is what the panel
  // reads. Sync BEFORE the final write so the import output lands in the log
  // the operator sees.
  // A timeout used to skip the sync entirely, so a 10-hour enrich run was
  // terminated and everything it scraped was silently discarded: the panel
  // reads Postgres, and only the scraper's local SQLite had the rows.
  // Sync on any exit where the child actually did work.
  if (code === 0 || killedByTimeout) {
    await syncToPostgres(run, scraperDir, buffer, null, shardDbPath);
    if (shardDbPath) {
      for (const suffix of ["", "-wal", "-shm"]) {
        try {
          rmSync(`${shardDbPath}${suffix}`, { force: true });
        } catch {
          /* best-effort temp cleanup */
        }
      }
    }
    await invalidateCatalogCaches();
    if (getMeiliConfig()) {
      try {
        const sinceIso = run.startedAt
          ? new Date(new Date(run.startedAt).getTime() - 5 * 60_000).toISOString()
          : null;
        const mRes = await syncLotsToMeilisearch(prisma, { since: sinceIso });
        appendLog(
          run.id,
          `\n${ts()} meilisearch: indexed ${mRes.indexed} lots into "${mRes.index}"\n`,
          buffer
        );
      } catch (e) {
        appendLog(run.id, `\n${ts()} meilisearch sync failed: ${e.message}\n`, buffer);
      }
    }
    void publishEvent("catalog.synced", {
      runId: run.id,
      jobName,
      ...parseProgress(buffer.text),
    });

    // Post-sync sniper analysis: record bid ticks, detect newly sold lots,
    // emit real-time SSE events, and auto-archive sold lot photos to R2.
    if (sniperBefore.size > 0) {
      try {
        const watchedIds = [...sniperBefore.keys()];
        const afterRows = await prisma.lot.findMany({
          where: { lotNumber: { in: watchedIds } },
          select: {
            lotNumber: true,
            year: true,
            make: true,
            model: true,
            currentBid: true,
            saleStatus: true,
            soldPrice: true,
            extra: true,
          },
        });
        let bidUpdates = 0;
        let newlySold = 0;
        for (const after of afterRows) {
          const prev = sniperBefore.get(after.lotNumber);
          if (!prev) continue;
          const newBid = after.currentBid ?? 0;
          const oldBid = prev.currentBid ?? 0;
          if (newBid > oldBid && newBid > 0) {
            bidUpdates++;
            void publishEvent("bid.updated", {
              lotNumber: after.lotNumber,
              year: after.year,
              make: after.make,
              model: after.model,
              previousBid: oldBid,
              currentBid: newBid,
            });
          }
          const extra = after.extra && typeof after.extra === "object" ? after.extra : {};
          const isSold = Boolean(extra.lot_sold) || /sold/i.test(after.saleStatus ?? "");
          if (isSold && prev.soldPrice === null && after.soldPrice === null && newBid > 0) {
            newlySold++;
            const soldAt = new Date();
            await prisma.lot.update({
              where: { lotNumber: after.lotNumber },
              data: { soldPrice: newBid, soldAt },
            });
            void publishEvent("lot.sold", {
              lotNumber: after.lotNumber,
              year: after.year,
              make: after.make,
              model: after.model,
              soldPrice: newBid,
              soldAt: soldAt.toISOString(),
            });
            void archiveLotIfNeeded(prisma, after.lotNumber, 12).catch(() => {});
          }
        }
        appendLog(
          run.id,
          `\n${ts()} sniper: ${bidUpdates} bid updates, ${newlySold} newly sold lots captured\n`,
          buffer
        );
      } catch (e) {
        appendLog(run.id, `\n${ts()} sniper post-pass failed: ${e.message}\n`, buffer);
      }
    }

    // Alerts evaluate against the data that was just synced. A failure here
    // must not mark a successful scrape as failed: the catalog is updated and
    // the alert is retried on the next run.
    try {
      // Both are plain ESM because the worker image ships `worker/`, `prisma/`,
      // `scripts/`, and `shared/` — it has no `src/` and no TypeScript loader.
      const { evaluateAlerts } = await import("../shared/alerts.mjs");
      const { deliver } = await import("../shared/notify.mjs");
      const res = await evaluateAlerts(prisma, deliver, { via: "sync" });
      appendLog(
        run.id,
        `\n${ts()} alerts: ${res.created} new, ${res.sent} sent, ` +
          `${res.failed} failed, ${res.skipped} awaiting a channel\n`,
        buffer
      );
    } catch (e) {
      appendLog(run.id, `\n${ts()} alerts failed: ${e.message}\n`, buffer);
    }
  }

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

  const finalStatus = killedByTimeout ? "failed" : code === 0 ? "success" : "failed";
  void publishEvent("job.finished", {
    runId: run.id,
    jobName,
    status: finalStatus,
    exitCode: code,
  });

  // Notify subscribed webhooks with `job_completed` event (fire-and-forget).
  try {
    const hooks = await prisma.webhook.findMany({
      where: { enabled: true, events: { has: "job_completed" } },
      take: 25,
    });
    for (const h of hooks) {
      await deliverWithRetry(
        { kind: h.kind, url: h.url, chatId: h.chatId, secret: h.secret ?? null },
        `Scraper job "${jobName}" ${finalStatus}`,
        `Run ${run.id} finished with exit code ${code}.`,
        {
          event: "job_completed",
          data: { runId: run.id, jobName, status: finalStatus, exitCode: code },
          onAttempt: async (info) => {
            await prisma.webhookDelivery
              .create({
                data: {
                  webhookId: h.id,
                  event: "job_completed",
                  status: info.ok ? "success" : "failed",
                  statusCode: info.status ?? null,
                  attempt: info.attempt,
                  durationMs: info.durationMs,
                  error: info.error ? String(info.error).slice(0, 300) : null,
                },
              })
              .catch(() => {});
          },
        }
      );
    }
  } catch (e) {
    console.error(`[${ts()}] job_completed webhook error:`, e.message);
  }

  console.log(`[${ts()}] run ${run.id} finished code=${code}`);
}

/**
 * Push the scraper's SQLite catalog into Postgres so the panel sees the work.
 * import-sqlite.mjs upserts on primary keys, so repeated runs are safe.
 */
async function syncToPostgres(
  run,
  scraperDir,
  buffer,
  sinceOverride = null,
  dbPathOverride = null
) {
  const dbPath = dbPathOverride || path.join(scraperDir, "data", "copart.db");
  if (!existsSync(dbPath)) {
    appendLog(run.id, `\n${ts()} sync skipped: ${dbPath} not found\n`, buffer);
    return false;
  }
  // Only push rows this run touched. A full 462k-lot import takes ~9 minutes.
  // The scraper stores scraped_at as "...123456+00:00" while JS emits
  // "...123Z"; compared as text, "Z" sorts after "0", so an exact boundary
  // would skip rows in the same second. A 5-minute margin costs a few
  // redundant upserts (idempotent) and avoids missing real changes.
  // `sinceOverride` lets the periodic sync roll its window forward instead of
  // re-scanning from run start every time.
  const since = sinceOverride
    ? new Date(new Date(sinceOverride).getTime() - 5 * 60_000).toISOString()
    : run.startedAt
      ? new Date(new Date(run.startedAt).getTime() - 5 * 60_000).toISOString()
      : null;
  const syncArgs = ["scripts/import-sqlite.mjs", dbPath];
  if (since) syncArgs.push("--since", since);
  appendLog(
    run.id,
    `\n${ts()} syncing ${dbPath} -> postgres${since ? ` (since ${since})` : ""}\n`,
    buffer
  );
  return await new Promise((resolve) => {
    const child = spawn(process.execPath, syncArgs, {
      cwd: "/app/admin",
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (b) => (out += b.toString()));
    child.stderr.on("data", (b) => (out += b.toString()));
    child.on("close", async (syncCode) => {
      // Keep only the tail: import prints one progress line per 10k lots.
      const tail = out.split("\n").filter((l) => l && !/^lots \d+000\//.test(l)).slice(-6).join("\n");
      appendLog(run.id, `${ts()} sync exit=${syncCode}\n${tail}\n`, buffer);
      resolve(syncCode === 0);
    });
  });
}

/**
 * Minimal 5-field cron matcher (min hour dom mon dow), UTC.
 * Mirrors lib/jobs.ts so the panel and worker agree on what an expression means.
 */
function cronField(spec, val, min, max) {
  for (const piece of String(spec).split(",")) {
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
}

function cronMatches(expr, d = new Date()) {
  const parts = String(expr || "").trim().split(/\s+/);
  if (parts.length !== 5) return false;
  return (
    cronField(parts[0], d.getUTCMinutes(), 0, 59) &&
    cronField(parts[1], d.getUTCHours(), 0, 23) &&
    cronField(parts[2], d.getUTCDate(), 1, 31) &&
    cronField(parts[3], d.getUTCMonth() + 1, 1, 12) &&
    cronField(parts[4], d.getUTCDay(), 0, 6)
  );
}

/**
 * Nothing ticked the schedule before this: Job.cron existed, cronMatches()
 * existed, and no caller ever invoked it, so scheduled jobs never ran and
 * JobRun stayed empty. Runs once a minute, records cron-triggered JobRuns.
 */
let lastCronMinute = null;

async function scheduleDue() {
  const now = new Date();
  const minuteKey = now.toISOString().slice(0, 16);
  if (lastCronMinute === minuteKey) return 0;
  lastCronMinute = minuteKey;

  const jobs = await prisma.job.findMany({
    where: { enabled: true, cron: { not: null } },
  });
  let queued = 0;
  for (const job of jobs) {
    if (!job.cron || !cronMatches(job.cron, now)) continue;
    // Serialise: never stack a second run behind an active one.
    const active = await prisma.jobRun.count({
      where: { jobName: job.name, status: { in: ["queued", "running"] } },
    });
    if (active > 0) {
      console.log(`[${ts()}] cron ${job.name} skipped: already active`);
      continue;
    }
    await prisma.jobRun.create({
      data: {
        jobId: job.id,
        jobName: job.name,
        status: "queued",
        trigger: "cron",
        config: (job.config ?? undefined) || undefined,
      },
    });
    await prisma.job.update({
      where: { id: job.id },
      data: { lastRunAt: now },
    });
    queued += 1;
    console.log(`[${ts()}] cron queued ${job.name} (${job.cron})`);
  }
  return queued;
}

/**
 * At boot this worker owns no child processes, so every `running` row belongs to
 * a worker that is gone. The 12-hour sweep below can't help: a run orphaned by a
 * restart seconds ago would sit at `running` until the age test finally matched,
 * which blocked nothing visibly but hid the real state from the panel and
 * silently skipped that run's sync. Reconcile them up front instead.
 */
async function reconcileOnBoot() {
  const orphans = await prisma.jobRun.findMany({
    where: { status: "running" },
    select: { id: true },
  });
  if (!orphans.length) return;
  await prisma.jobRun.updateMany({
    where: { id: { in: orphans.map((o) => o.id) } },
    data: {
      status: "failed",
      finishedAt: new Date(),
      message: "Abandoned: the worker restarted while this run was in flight.",
    },
  });
  console.log(`[${ts()}] reconciled ${orphans.length} orphaned run(s)`);
}

const WORKER_STARTED_AT = new Date();
const WORKER_HOST = os.hostname();
const HEARTBEAT_MS = Number(process.env.WORKER_HEARTBEAT_MS ?? 15_000);
const RETENTION_DAYS = Number(process.env.LOG_RETENTION_DAYS ?? 30);
let activeRunState = { status: "idle", currentRunId: null, currentJobName: null };
let lastPruneDay = null;

async function writeHeartbeat() {
  try {
    await prisma.workerHeartbeat.upsert({
      where: { id: "default" },
      create: {
        id: "default",
        hostname: WORKER_HOST,
        pid: process.pid,
        status: activeRunState.status,
        currentRunId: activeRunState.currentRunId,
        currentJobName: activeRunState.currentJobName,
        startedAt: WORKER_STARTED_AT,
        lastSeenAt: new Date(),
      },
      update: {
        hostname: WORKER_HOST,
        pid: process.pid,
        status: activeRunState.status,
        currentRunId: activeRunState.currentRunId,
        currentJobName: activeRunState.currentJobName,
        lastSeenAt: new Date(),
      },
    });
  } catch {
    /* transient DB error: retry on next tick */
  }
}

async function pruneOldTelemetry() {
  const day = new Date().toISOString().slice(0, 10);
  if (lastPruneDay === day) return;
  lastPruneDay = day;
  const cutoff = new Date(Date.now() - RETENTION_DAYS * 86_400_000);
  try {
    const [reqRes, delRes] = await Promise.all([
      prisma.apiRequestLog.deleteMany({ where: { createdAt: { lt: cutoff } } }),
      prisma.webhookDelivery.deleteMany({ where: { createdAt: { lt: cutoff } } }),
    ]);
    if (reqRes.count || delRes.count) {
      console.log(
        `[${ts()}] pruned telemetry >${RETENTION_DAYS}d: apiRequestLogs=${reqRes.count} webhookDeliveries=${delRes.count}`
      );
    }
  } catch (e) {
    console.error(`[${ts()}] telemetry prune error:`, e.message);
  }
}

const inFlightRuns = new Set();

async function claimById(runId) {
  if (inFlightRuns.has(runId)) return false;
  const run = await prisma.jobRun.findUnique({ where: { id: runId } });
  if (!run || run.status !== "queued") return false;
  inFlightRuns.add(runId);
  activeRunState = { status: "running", currentRunId: run.id, currentJobName: run.jobName };
  await writeHeartbeat();
  try {
    await runOne(run);
  } finally {
    inFlightRuns.delete(runId);
    activeRunState = { status: "idle", currentRunId: null, currentJobName: null };
    await writeHeartbeat();
  }
  return true;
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

  // Prioritise on-demand API lot refreshes ahead of long batch jobs.
  const next =
    (await prisma.jobRun.findFirst({
      where: { status: "queued", jobName: "refresh" },
      orderBy: { createdAt: "asc" },
    })) ??
    (await prisma.jobRun.findFirst({
      where: { status: "queued" },
      orderBy: { createdAt: "asc" },
    }));
  if (!next) return false;
  return claimById(next.id);
}

async function main() {
  console.log(`[${ts()}] worker up`);
  console.log(`  scraper dir : ${path.resolve(SCRAPER_DIR)}`);
  // Never print the bearer token: it grants CDP access to the browser.
  console.log(
    `  browserless : ${BROWSERLESS ? BROWSERLESS.replace(/token=[^&]*/, "token=***") : "(not set — using local Chrome)"}`
  );
  console.log(`  redis/bull  : ${getRedisUrl() ? "enabled (BullMQ + Pub/Sub)" : "disabled (Postgres polling)"}`);
  const meiliCfg = getMeiliConfig();
  console.log(`  meilisearch : ${meiliCfg ? `enabled (index=${meiliCfg.index})` : "disabled (Postgres pg_trgm)"}`);
  const envProxyCount = (process.env.PROXY_POOL ?? "").split(/[\r\n,]+/).filter((s) => s.trim()).length;
  console.log(`  proxy pool  : ${envProxyCount ? `${envProxyCount} proxies from PROXY_POOL env` : "(from DB settings / direct)"}`);
  console.log(`  poll        : ${POLL_MS}ms`);
  console.log(`  scheduler   : cron evaluator active (UTC)`);

  let stopping = false;
  let bullWorker = null;
  const stop = () => {
    stopping = true;
    activeRunState = { ...activeRunState, status: "stopping" };
    void writeHeartbeat();
    if (bullWorker) void bullWorker.close().catch(() => {});
    console.log(`[${ts()}] draining…`);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);

  await reconcileOnBoot();
  await writeHeartbeat();
  const hbTimer = setInterval(() => void writeHeartbeat(), HEARTBEAT_MS);

  // Backfill Meilisearch in the background on startup if the index is currently empty.
  void backfillMeiliIfEmpty(prisma, (msg) => console.log(`[${ts()}] ${msg}`));

  bullWorker = startBullWorker(async ({ runId }) => {
    if (stopping || !runId) return;
    await claimById(runId);
  }, Number(process.env.BULL_CONCURRENCY ?? 2));

  while (!stopping) {
    try {
      await pruneOldTelemetry();
      // Check the schedule first so a due job is queued before claiming.
      await scheduleDue();
      const did = await claim();
      if (!did) await new Promise((r) => setTimeout(r, POLL_MS));
    } catch (e) {
      console.error(`[${ts()}] claim error:`, e.message);
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
  }

  clearInterval(hbTimer);
  if (bullWorker) await bullWorker.close().catch(() => {});
  await prisma.$disconnect();
  process.exit(0);
}

main().catch(async (e) => {
  console.error("worker crashed:", e);
  await prisma.$disconnect();
  process.exit(1);
});
