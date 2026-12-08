import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireRole, HttpError, audit } from "@/lib/auth";
import { evaluateAlerts } from "@/lib/alerts";
import { deliver } from "@/lib/notify";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Alert history and a manual evaluation.
 *
 * The worker evaluates alerts after a sync; this lets a user check the result
 * without waiting for a scrape, which is also how the feature is verified.
 */
export async function GET(req: Request) {
  try {
    const p = await requireRole("viewer");
    const u = new URL(req.url);
    const limit = Math.min(100, Math.max(1, Number(u.searchParams.get("limit") ?? 30)));
    const alerts = await prisma.alert.findMany({
      where: { userId: p.userId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
    return NextResponse.json({
      alerts,
      unsent: alerts.filter((a) => !a.sentAt).length,
    });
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
    const p = await requireRole("viewer");
    const body = await req.json().catch(() => ({}));

    if (body?.action === "run") {
      // Scoped to the caller: a viewer must not trigger another user's sends.
      const res = await evaluateAlerts(prisma as never, deliver as never, {
        onlyUserId: p.userId,
        via: `manual-${p.userId}`,
      });
      await audit(p, "alert.run", p.userId, {
        created: res.created,
        sent: res.sent,
        failed: res.failed,
      });
      return NextResponse.json(res);
    }

    if (body?.action === "read") {
      // Mark every unsent alert as seen: the in-app equivalent of delivery.
      const res = await prisma.alert.updateMany({
        where: { userId: p.userId, sentAt: null, error: null },
        data: { sentAt: new Date() },
      });
      await audit(p, "alert.read", p.userId, { count: res.count });
      return NextResponse.json({ ok: true, count: res.count });
    }

    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "error" },
      { status }
    );
  }
}
