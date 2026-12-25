import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { prisma } from "@/lib/db";
import { authenticateApiRequest } from "@/lib/api-auth";
import { pingRedis } from "@/lib/redis";
import { renderPrometheusMetrics } from "@/lib/telemetry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function matchesMetricsToken(req: Request): boolean {
  const expected = (process.env.METRICS_TOKEN ?? "").trim();
  if (!expected) return false;
  const auth = req.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
  const provided = m ? m[1].trim() : "";
  if (!provided || provided.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
}

/**
 * GET /api/metrics — Prometheus exposition format metrics.
 * Auth: `Authorization: Bearer <METRICS_TOKEN>` OR API key (`admin` scope) OR admin session.
 */
export async function GET(req: Request) {
  let authorized = matchesMetricsToken(req);
  if (!authorized) {
    try {
      await authenticateApiRequest(req, "admin");
      authorized = true;
    } catch {
      authorized = false;
    }
  }
  if (!authorized) {
    return NextResponse.json(
      {
        error: {
          code: "UNAUTHORIZED",
          message: "Requires METRICS_TOKEN bearer token or admin API key/session.",
        },
      },
      { status: 401 }
    );
  }

  const [lots, sales, hb, redis] = await Promise.all([
    prisma.lot.count().catch(() => 0),
    prisma.sale.count().catch(() => 0),
    prisma.workerHeartbeat.findUnique({ where: { id: "default" } }).catch(() => null),
    pingRedis(),
  ]);

  const workerOnline =
    hb && Date.now() - hb.lastSeenAt.getTime() < 60_000 ? 1 : 0;

  const body = renderPrometheusMetrics({
    copart_catalog_lots_total: lots,
    copart_catalog_sales_total: sales,
    copart_worker_online: workerOnline,
    copart_redis_connected: redis.ok ? 1 : 0,
  });

  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; version=0.0.4; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
