export type RateLimitResult = {
  allowed: boolean;
  limit: number;
  remaining: number;
  /** Unix timestamp (seconds) when the current window resets. */
  resetAt: number;
  retryAfterSec: number;
};

type Bucket = {
  windowId: number;
  count: number;
};

const WINDOW_MS = 60_000;
const MAX_BUCKETS = 10_000;

/**
 * Fixed-window per-minute rate limiter.
 * Zero external dependencies so Vercel and single-VPS Docker behave identically.
 */
export class FixedWindowRateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  check(key: string, limitPerMin: number, nowMs = Date.now()): RateLimitResult {
    const limit = Math.max(1, Math.trunc(limitPerMin));
    const windowId = Math.floor(nowMs / WINDOW_MS);
    const resetMs = (windowId + 1) * WINDOW_MS;
    const resetAt = Math.ceil(resetMs / 1000);

    if (this.buckets.size > MAX_BUCKETS) {
      for (const [k, b] of this.buckets) {
        if (b.windowId < windowId) this.buckets.delete(k);
      }
    }

    const existing = this.buckets.get(key);
    let count: number;
    if (!existing || existing.windowId !== windowId) {
      count = 1;
      this.buckets.set(key, { windowId, count });
    } else {
      count = existing.count + 1;
      existing.count = count;
    }

    const allowed = count <= limit;
    const remaining = Math.max(0, limit - count);
    const retryAfterSec = allowed
      ? 0
      : Math.max(1, Math.ceil((resetMs - nowMs) / 1000));

    return { allowed, limit, remaining, resetAt, retryAfterSec };
  }

  clear(): void {
    this.buckets.clear();
  }
}

const g = globalThis as unknown as { __copartApiRateLimiter?: FixedWindowRateLimiter };

export const apiRateLimiter =
  g.__copartApiRateLimiter ?? (g.__copartApiRateLimiter = new FixedWindowRateLimiter());

export function rateLimitHeaders(r: RateLimitResult): Record<string, string> {
  const h: Record<string, string> = {
    "X-RateLimit-Limit": String(r.limit),
    "X-RateLimit-Remaining": String(r.remaining),
    "X-RateLimit-Reset": String(r.resetAt),
  };
  if (!r.allowed && r.retryAfterSec > 0) {
    h["Retry-After"] = String(r.retryAfterSec);
  }
  return h;
}
