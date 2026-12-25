import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { HttpError, atLeast, audit, requireRole } from "@/lib/auth";
import {
  MAX_RATE_LIMIT_PER_MIN,
  normalizeRequestedScopes,
} from "@/lib/api-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(
  req: Request,
  ctx: { params: Promise<{ id: string }> }
) {
  try {
    const p = await requireRole("viewer");
    const { id } = await ctx.params;
    const existing = await prisma.apiKey.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json({ error: "not found" }, { status: 404 });
    }
    if (existing.userId !== p.userId && !atLeast(p.role, "admin")) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const body = await req.json().catch(() => ({}));
    const data: Record<string, unknown> = {};

    if (body?.name !== undefined) {
      const name = String(body.name).trim();
      if (!name) return NextResponse.json({ error: "name cannot be empty" }, { status: 400 });
      data.name = name.slice(0, 80);
    }
    if (body?.scopes !== undefined) {
      const scopeRes = normalizeRequestedScopes(body.scopes, p.role);
      if (!scopeRes.ok) {
        return NextResponse.json({ error: scopeRes.message }, { status: scopeRes.status });
      }
      data.scopes = scopeRes.scopes;
    }
    if (body?.rateLimitPerMin !== undefined) {
      const rl = Number(body.rateLimitPerMin);
      if (!Number.isFinite(rl) || rl < 1 || rl > MAX_RATE_LIMIT_PER_MIN) {
        return NextResponse.json(
          { error: `rateLimitPerMin must be 1..${MAX_RATE_LIMIT_PER_MIN}` },
          { status: 400 }
        );
      }
      data.rateLimitPerMin = Math.trunc(rl);
    }
    if (body?.monthlyQuota !== undefined) {
      if (body.monthlyQuota === null || body.monthlyQuota === "") {
        data.monthlyQuota = null;
      } else {
        const mq = Number(body.monthlyQuota);
        if (!Number.isFinite(mq) || mq < 1 || mq > 100_000_000) {
          return NextResponse.json(
            { error: "monthlyQuota must be 1..100000000 or null" },
            { status: 400 }
          );
        }
        data.monthlyQuota = Math.trunc(mq);
      }
    }
    if (body?.revoke === true && !existing.revokedAt) {
      data.revokedAt = new Date();
    }

    const updated = await prisma.apiKey.update({
      where: { id },
      data: data as never,
      select: {
        id: true,
        name: true,
        prefix: true,
        scopes: true,
        rateLimitPerMin: true,
        monthlyQuota: true,
        lastUsedAt: true,
        expiresAt: true,
        revokedAt: true,
        createdAt: true,
      },
    });

    await audit(
      p,
      body?.revoke === true ? "api_key.revoke" : "api_key.update",
      id,
      { name: updated.name }
    );

    return NextResponse.json({ apiKey: updated });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "error" },
      { status }
    );
  }
}

export async function DELETE(
  _req: Request,
  ctx: { params: Promise<{ id: string }> }
) {
  try {
    const p = await requireRole("viewer");
    const { id } = await ctx.params;
    const existing = await prisma.apiKey.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json({ error: "not found" }, { status: 404 });
    }
    if (existing.userId !== p.userId && !atLeast(p.role, "admin")) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    await prisma.apiKey.delete({ where: { id } });
    await audit(p, "api_key.delete", id, { prefix: existing.prefix });
    return NextResponse.json({ ok: true });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "error" },
      { status }
    );
  }
}
