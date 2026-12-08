import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Unauthenticated liveness probe for Caddy / uptime monitors.
 * Reports only what a monitor needs: is the app up and is the DB reachable.
 * No counts, no config, nothing that leaks without a session.
 */
export async function GET() {
  const started = Date.now();
  try {
    await prisma.$queryRaw`SELECT 1`;
    return NextResponse.json(
      {
        status: "ok",
        db: "up",
        latencyMs: Date.now() - started,
        time: new Date().toISOString(),
      },
      { headers: { "cache-control": "no-store" } }
    );
  } catch (e) {
    return NextResponse.json(
      {
        status: "degraded",
        db: "down",
        error: e instanceof Error ? e.message : "unknown",
        time: new Date().toISOString(),
      },
      { status: 503, headers: { "cache-control": "no-store" } }
    );
  }
}
