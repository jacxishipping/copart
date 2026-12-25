import "server-only";
import { cacheGetOrSet as cacheGetOrSetRaw } from "../../shared/redis.mjs";

export {
  EVENTS_CHANNEL,
  JOBS_QUEUE_NAME,
  getRedisUrl,
  getRedis,
  createRedisSubscriber,
  publishEvent,
  checkRateLimitRedis,
  checkMonthlyQuotaRedis,
  invalidateCatalogCaches,
  enqueueBullJob,
  pingRedis,
} from "../../shared/redis.mjs";

export function cacheGetOrSet<T>(
  key: string,
  ttlSec: number,
  loader: () => Promise<T>
): Promise<{ value: T; hit: boolean }> {
  return cacheGetOrSetRaw(key, ttlSec, loader) as Promise<{ value: T; hit: boolean }>;
}
