/**
 * Shared Redis / Render Key Value + BullMQ + Pub/Sub layer.
 * Plain ESM so both Next.js (`src/`) and the worker container (`worker/index.mjs`)
 * share one implementation with automatic graceful fallback when REDIS_URL is unset.
 */
import Redis from "ioredis";
import { Queue, Worker } from "bullmq";

export const EVENTS_CHANNEL = "copart:events";
export const JOBS_QUEUE_NAME = "copart-jobs";

const g = globalThis;

export function getRedisUrl() {
  return (process.env.REDIS_URL ?? "").trim() || null;
}

/** Lazily create a shared ioredis client for cache, rate-limits, and publishing. */
export function getRedis() {
  const url = getRedisUrl();
  if (!url) return null;
  if (!g.__copartRedis) {
    const client = new Redis(url, {
      maxRetriesPerRequest: 2,
      enableReadyCheck: true,
      lazyConnect: false,
      retryStrategy: (times) => Math.min(times * 250, 3000),
    });
    client.on("error", () => {
      /* errors are handled per-call with graceful fallback */
    });
    g.__copartRedis = client;
  }
  return g.__copartRedis;
}

/** Create a dedicated subscriber connection for Redis Pub/Sub (cannot share command conn). */
export function createRedisSubscriber() {
  const url = getRedisUrl();
  if (!url) return null;
  const sub = new Redis(url, {
    maxRetriesPerRequest: null,
    retryStrategy: (times) => Math.min(times * 500, 5000),
  });
  sub.on("error", () => {});
  return sub;
}

/** Connection options object for BullMQ (requires maxRetriesPerRequest: null). */
function bullConnection() {
  const url = getRedisUrl();
  if (!url) return null;
  const u = new URL(url);
  return {
    host: u.hostname,
    port: Number(u.port) || 6379,
    username: u.username ? decodeURIComponent(u.username) : undefined,
    password: u.password ? decodeURIComponent(u.password) : undefined,
    tls: u.protocol === "rediss:" ? {} : undefined,
    maxRetriesPerRequest: null,
  };
}

/** Publish a real-time JSON event over Redis Pub/Sub (no-op if Redis unavailable). */
export async function publishEvent(type, payload) {
  const r = getRedis();
  if (!r) return false;
  try {
    await r.publish(
      EVENTS_CHANNEL,
      JSON.stringify({ type, payload, ts: new Date().toISOString() })
    );
    return true;
  } catch {
    return false;
  }
}

/** Distributed fixed-window per-minute rate limit in Redis. Returns null if Redis unavailable. */
export async function checkRateLimitRedis(key, limitPerMin) {
  const r = getRedis();
  if (!r) return null;
  const limit = Math.max(1, Math.trunc(limitPerMin));
  const nowMs = Date.now();
  const windowId = Math.floor(nowMs / 60_000);
  const resetMs = (windowId + 1) * 60_000;
  const resetAt = Math.ceil(resetMs / 1000);
  const redisKey = `rl:${key}:${windowId}`;
  try {
    const count = await r.incr(redisKey);
    if (count === 1) await r.expire(redisKey, 65);
    const allowed = count <= limit;
    return {
      allowed,
      limit,
      remaining: Math.max(0, limit - count),
      resetAt,
      retryAfterSec: allowed ? 0 : Math.max(1, Math.ceil((resetMs - nowMs) / 1000)),
    };
  } catch {
    return null;
  }
}

/** Distributed monthly quota counter in Redis. Returns null if Redis unavailable. */
export async function checkMonthlyQuotaRedis(apiKeyId, monthlyQuota) {
  const r = getRedis();
  if (!r) return null;
  const now = new Date();
  const ym = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const redisKey = `quota:${apiKeyId}:${ym}`;
  try {
    const used = await r.incr(redisKey);
    if (used === 1) await r.expire(redisKey, 35 * 86_400);
    return {
      allowed: used <= monthlyQuota,
      limit: monthlyQuota,
      used,
      remaining: Math.max(0, monthlyQuota - used),
    };
  } catch {
    return null;
  }
}

/** JSON cache read-through in Redis with TTL seconds. */
export async function cacheGetOrSet(key, ttlSec, loader) {
  const r = getRedis();
  if (r) {
    try {
      const hit = await r.get(`cache:${key}`);
      if (hit !== null) {
        return { value: JSON.parse(hit), hit: true };
      }
    } catch {
      /* fall through to loader */
    }
  }
  const value = await loader();
  if (r) {
    r.set(`cache:${key}`, JSON.stringify(value), "EX", ttlSec).catch(() => {});
  }
  return { value, hit: false };
}

/** Invalidate cached catalog summaries after a scrape sync. */
export async function invalidateCatalogCaches() {
  const r = getRedis();
  if (!r) return;
  try {
    await r.del("cache:v1:facets", "cache:v1:stats", "cache:v1:yards", "cache:v1:makes");
  } catch {
    /* ignore */
  }
}

/** Enqueue a JobRun ID onto BullMQ (refresh gets priority 1; batch jobs priority 10). */
export async function enqueueBullJob(runId, jobName) {
  const connection = bullConnection();
  if (!connection) return false;
  try {
    if (!g.__copartBullQueue) {
      g.__copartBullQueue = new Queue(JOBS_QUEUE_NAME, { connection });
    }
    await g.__copartBullQueue.add(
      jobName,
      { runId, jobName },
      {
        jobId: runId,
        priority: jobName === "refresh" ? 1 : 10,
        attempts: 1,
        removeOnComplete: 200,
        removeOnFail: 200,
      }
    );
    return true;
  } catch {
    return false;
  }
}

/** Start a BullMQ worker consuming `copart-jobs` if REDIS_URL is configured. */
export function startBullWorker(processor, concurrency = 1) {
  const connection = bullConnection();
  if (!connection) return null;
  const worker = new Worker(
    JOBS_QUEUE_NAME,
    async (job) => {
      await processor(job.data);
    },
    { connection, concurrency }
  );
  worker.on("error", () => {});
  return worker;
}

/** Quick Redis connectivity ping for health checks. */
export async function pingRedis() {
  const r = getRedis();
  if (!r) return { configured: false, ok: false };
  const t0 = Date.now();
  try {
    const res = await r.ping();
    return { configured: true, ok: res === "PONG", latencyMs: Date.now() - t0 };
  } catch (e) {
    return {
      configured: true,
      ok: false,
      latencyMs: Date.now() - t0,
      error: e instanceof Error ? e.message : "ping failed",
    };
  }
}
