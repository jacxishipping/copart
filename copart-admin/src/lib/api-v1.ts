import "server-only";
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { prisma } from "./db";
import { HttpError } from "./auth";
import {
  ApiAuthError,
  authenticateApiRequest,
  type ApiPrincipal,
  type ApiScope,
} from "./api-auth";
import { apiRateLimiter, rateLimitHeaders } from "./rate-limit";
import { PAGE_MAX } from "./lot-query";

export class ApiV1Error extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function corsHeaders(): Record<string, string> {
  const origin = process.env.API_CORS_ORIGIN?.trim() || "*";
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, X-API-Key, Content-Type",
    "Access-Control-Expose-Headers":
      "X-Request-Id, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset, X-Quota-Limit, X-Quota-Remaining, X-Export-Rows, X-Export-Total, X-Export-Truncated",
    "Access-Control-Max-Age": "86400",
  };
}

export function corsPreflight(): Response {
  return new Response(null, { status: 204, headers: corsHeaders() });
}

export function parsePagination(
  q: URLSearchParams,
  defaultPerPage = 50,
  maxPerPage = PAGE_MAX
): { page: number; perPage: number; skip: number } {
  const pRaw = Number(q.get("page"));
  const ppRaw = Number(q.get("perPage") ?? q.get("limit"));
  const page = Number.isFinite(pRaw) && pRaw >= 1 ? Math.trunc(pRaw) : 1;
  const perPage =
    Number.isFinite(ppRaw) && ppRaw >= 1
      ? Math.min(maxPerPage, Math.trunc(ppRaw))
      : defaultPerPage;
  return { page, perPage, skip: (page - 1) * perPage };
}

export const LOT_SUMMARY_SELECT = {
  lotNumber: true,
  saleId: true,
  year: true,
  make: true,
  model: true,
  trim: true,
  bodyStyle: true,
  damage: true,
  secondaryDamage: true,
  condition: true,
  odometer: true,
  odometerMiles: true,
  engine: true,
  drive: true,
  transmission: true,
  fuel: true,
  color: true,
  keysPresent: true,
  currentBid: true,
  buyNow: true,
  retailValue: true,
  minBid: true,
  bidStatus: true,
  saleStatus: true,
  auctionDate: true,
  yard: true,
  yardName: true,
  yardState: true,
  titleType: true,
  titleState: true,
  imageCount: true,
  images: true,
  vin: true,
  lotUrl: true,
  detailEnriched: true,
  scrapedAt: true,
} as const;

export function serializeLotSummary(row: Record<string, unknown>) {
  const images = Array.isArray(row.images) ? row.images : [];
  return {
    ...row,
    thumbnailUrl: typeof images[0] === "string" ? images[0] : null,
    images,
    detailEnriched: Boolean(row.detailEnriched),
  };
}

export function serializeLotDetail(
  lot: Record<string, unknown>,
  extras: {
    sale?: Record<string, unknown> | null;
    recentBids?: unknown[];
    priceSummary?: Record<string, unknown> | null;
  } = {}
) {
  const extra =
    lot.extra && typeof lot.extra === "object" && !Array.isArray(lot.extra)
      ? (lot.extra as Record<string, unknown>)
      : {};
  const images = Array.isArray(lot.images) ? lot.images : [];

  return {
    ...lot,
    detailEnriched: Boolean(lot.detailEnriched),
    thumbnailUrl: typeof images[0] === "string" ? images[0] : null,
    images,
    media: {
      images,
      thumbs: Array.isArray(extra.image_thumbs) ? extra.image_thumbs : [],
      hires: Array.isArray(extra.image_hires) ? extra.image_hires : [],
      types: Array.isArray(extra.image_types) ? extra.image_types : [],
      engineVideo: Array.isArray(extra.engine_video) ? extra.engine_video : [],
    },
    announcements: extra.announcements ?? null,
    announcementFlags: Array.isArray(extra.announcement_flags)
      ? extra.announcement_flags
      : [],
    damageReport: {
      panels: Array.isArray(extra.damage_details) ? extra.damage_details : [],
      groups:
        extra.damage_groups && typeof extra.damage_groups === "object"
          ? extra.damage_groups
          : {},
      crDamages: Array.isArray(extra.cr_damages) ? extra.cr_damages : [],
    },
    reserveMet: extra.reserve_met ?? null,
    lotSold: extra.lot_sold ?? null,
    ...(extras.sale !== undefined ? { sale: extras.sale } : {}),
    ...(extras.recentBids !== undefined ? { recentBids: extras.recentBids } : {}),
    ...(extras.priceSummary !== undefined ? { priceSummary: extras.priceSummary } : {}),
  };
}

export function serializeSale(sale: Record<string, unknown>) {
  const countObj = sale._count as { lots?: number } | undefined;
  const { _count: _ignored, ...rest } = sale;
  return {
    ...rest,
    ...(countObj ? { lotCount: countObj.lots ?? 0 } : {}),
  };
}

export type ApiV1Context = {
  req: Request;
  url: URL;
  principal: ApiPrincipal | null;
  requestId: string;
};

export type ApiV1Result =
  | {
      data: unknown;
      meta?: Record<string, unknown>;
      status?: number;
      headers?: Record<string, string>;
    }
  | Response;

function clientIp(req: Request): string | null {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim().slice(0, 64);
  return req.headers.get("x-real-ip")?.slice(0, 64) ?? null;
}

function logApiRequest(
  req: Request,
  url: URL,
  principal: ApiPrincipal | null,
  status: number,
  durationMs: number
) {
  const shouldLog =
    principal?.authMethod === "api_key" || process.env.API_LOG_ALL === "true";
  if (!shouldLog) return;
  prisma.apiRequestLog
    .create({
      data: {
        apiKeyId: principal?.apiKeyId ?? null,
        userId: principal?.userId ?? null,
        method: req.method,
        path: url.pathname.slice(0, 200),
        status,
        durationMs,
        ip: clientIp(req),
        userAgent: req.headers.get("user-agent")?.slice(0, 300) ?? null,
      },
    })
    .catch(() => {});
}

/**
 * Uniform wrapper for every `/api/v1/*` route handler:
 * - CORS + X-Request-Id headers
 * - API key / session auth + scope enforcement
 * - Per-key rate limiting with X-RateLimit-* headers
 * - Uniform `{ data, meta?, requestId }` / `{ error: { code, message }, requestId }` envelopes
 * - Fire-and-forget request logging for API-key traffic
 */
export async function withApiV1(
  req: Request,
  opts: { scope?: ApiScope | null },
  handler: (ctx: ApiV1Context) => Promise<ApiV1Result>
): Promise<Response> {
  const started = Date.now();
  const requestId = randomUUID();
  const url = new URL(req.url);
  const baseHeaders: Record<string, string> = {
    ...corsHeaders(),
    "X-Request-Id": requestId,
  };
  let principal: ApiPrincipal | null = null;

  try {
    if (opts.scope) {
      principal = await authenticateApiRequest(req, opts.scope);
      const rlKey = principal.apiKeyId
        ? `key:${principal.apiKeyId}`
        : `session:${principal.userId}`;
      const rl = apiRateLimiter.check(rlKey, principal.rateLimitPerMin);
      Object.assign(baseHeaders, rateLimitHeaders(rl));
      if (!rl.allowed) {
        logApiRequest(req, url, principal, 429, Date.now() - started);
        return NextResponse.json(
          {
            error: {
              code: "RATE_LIMITED",
              message: `Rate limit of ${rl.limit} requests/minute exceeded.`,
            },
            requestId,
          },
          { status: 429, headers: baseHeaders }
        );
      }

      // Optional monthly quota cap per API key (UTC calendar month).
      if (principal.apiKeyId && principal.monthlyQuota && principal.monthlyQuota > 0) {
        const now = new Date();
        const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
        const used = await prisma.apiRequestLog.count({
          where: { apiKeyId: principal.apiKeyId, createdAt: { gte: monthStart } },
        });
        const remaining = Math.max(0, principal.monthlyQuota - used);
        baseHeaders["X-Quota-Limit"] = String(principal.monthlyQuota);
        baseHeaders["X-Quota-Remaining"] = String(Math.max(0, remaining - 1));
        if (used >= principal.monthlyQuota) {
          logApiRequest(req, url, principal, 429, Date.now() - started);
          return NextResponse.json(
            {
              error: {
                code: "QUOTA_EXCEEDED",
                message: `Monthly quota of ${principal.monthlyQuota} requests reached.`,
              },
              requestId,
            },
            { status: 429, headers: baseHeaders }
          );
        }
      }
    }

    const result = await handler({ req, url, principal, requestId });

    if (result instanceof Response) {
      for (const [k, v] of Object.entries(baseHeaders)) {
        if (!result.headers.has(k)) result.headers.set(k, v);
      }
      logApiRequest(req, url, principal, result.status, Date.now() - started);
      return result;
    }

    const status = result.status ?? 200;
    const headers = { ...baseHeaders, ...(result.headers ?? {}) };
    logApiRequest(req, url, principal, status, Date.now() - started);
    return NextResponse.json(
      {
        data: result.data,
        ...(result.meta ? { meta: result.meta } : {}),
        requestId,
      },
      { status, headers }
    );
  } catch (e) {
    let status = 500;
    let code = "INTERNAL_ERROR";
    let message = "Internal server error";
    let details: unknown;

    if (e instanceof ApiV1Error) {
      status = e.status;
      code = e.code;
      message = e.message;
      details = e.details;
    } else if (e instanceof ApiAuthError) {
      status = e.status;
      code = e.code;
      message = e.message;
    } else if (e instanceof HttpError) {
      status = e.status;
      code = status === 401 ? "UNAUTHORIZED" : status === 403 ? "FORBIDDEN" : "HTTP_ERROR";
      message = e.message;
    } else if (e instanceof Error) {
      message = e.message;
    }

    logApiRequest(req, url, principal, status, Date.now() - started);
    return NextResponse.json(
      {
        error: {
          code,
          message,
          ...(details !== undefined ? { details } : {}),
        },
        requestId,
      },
      { status, headers: baseHeaders }
    );
  }
}
