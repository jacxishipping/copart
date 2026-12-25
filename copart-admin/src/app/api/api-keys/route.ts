import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { HttpError, atLeast, audit, requireRole } from "@/lib/auth";
import {
  DEFAULT_RATE_LIMIT_PER_MIN,
  MAX_RATE_LIMIT_PER_MIN,
  allowedScopesForRole,
  generateApiKey,
  normalizeRequestedScopes,
} from "@/lib/api-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_KEYS_PER_USER = 20;
const NAME_MAX = 80;

export async function GET(req: Request) {
  try {
    const p = await requireRole("viewer");
    const u = new URL(req.url);
    const showAll = u.searchParams.get("all") === "1" && atLeast(p.role, "admin");
    const since24h = new Date(Date.now() - 24 * 3600_000);
    const since7d = new Date(Date.now() - 7 * 86_400_000);
    const nowDate = new Date();
    const monthStart = new Date(Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), 1));
    const scopeWhere = showAll ? {} : { userId: p.userId };

    const [keys, usage24h, usageMonth, endpointStats, recentLogs] = await Promise.all([
      prisma.apiKey.findMany({
        where: scopeWhere,
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          userId: true,
          name: true,
          prefix: true,
          scopes: true,
          rateLimitPerMin: true,
          monthlyQuota: true,
          lastUsedAt: true,
          expiresAt: true,
          revokedAt: true,
          createdAt: true,
          user: { select: { email: true, role: true } },
        },
      }),
      prisma.apiRequestLog.groupBy({
        by: ["apiKeyId"],
        where: { apiKeyId: { not: null }, createdAt: { gte: since24h }, ...scopeWhere },
        _count: { _all: true },
      }),
      prisma.apiRequestLog.groupBy({
        by: ["apiKeyId"],
        where: { apiKeyId: { not: null }, createdAt: { gte: monthStart }, ...scopeWhere },
        _count: { _all: true },
      }),
      prisma.apiRequestLog.groupBy({
        by: ["method", "path"],
        where: { createdAt: { gte: since7d }, ...scopeWhere },
        _count: { _all: true },
        _avg: { durationMs: true },
        orderBy: { _count: { path: "desc" } },
        take: 15,
      }),
      prisma.apiRequestLog.findMany({
        where: scopeWhere,
        orderBy: { createdAt: "desc" },
        take: 40,
        select: {
          id: true,
          method: true,
          path: true,
          status: true,
          durationMs: true,
          ip: true,
          createdAt: true,
          apiKey: { select: { name: true, prefix: true } },
        },
      }),
    ]);

    const counts24h = new Map<string, number>();
    for (const row of usage24h) {
      if (row.apiKeyId) counts24h.set(row.apiKeyId, row._count._all);
    }
    const countsMonth = new Map<string, number>();
    for (const row of usageMonth) {
      if (row.apiKeyId) countsMonth.set(row.apiKeyId, row._count._all);
    }

    const now = Date.now();
    const formattedKeys = keys.map((k) => ({
      ...k,
      requests24h: counts24h.get(k.id) ?? 0,
      requestsMonth: countsMonth.get(k.id) ?? 0,
      status: k.revokedAt
        ? "revoked"
        : k.expiresAt && k.expiresAt.getTime() <= now
          ? "expired"
          : "active",
    }));

    return NextResponse.json({
      keys: formattedKeys,
      allowedScopes: allowedScopesForRole(p.role),
      topEndpoints: endpointStats.map((e) => ({
        method: e.method,
        path: e.path,
        requests7d: e._count._all,
        avgDurationMs: Math.round(e._avg.durationMs ?? 0),
      })),
      recentLogs,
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
    const name = String(body?.name ?? "").trim();
    if (!name) {
      return NextResponse.json({ error: "name is required" }, { status: 400 });
    }

    const scopeRes = normalizeRequestedScopes(
      body?.scopes ?? ["read"],
      p.role
    );
    if (!scopeRes.ok) {
      return NextResponse.json({ error: scopeRes.message }, { status: scopeRes.status });
    }

    const rlRaw = Number(body?.rateLimitPerMin ?? DEFAULT_RATE_LIMIT_PER_MIN);
    const rateLimitPerMin = Number.isFinite(rlRaw)
      ? Math.min(MAX_RATE_LIMIT_PER_MIN, Math.max(1, Math.trunc(rlRaw)))
      : DEFAULT_RATE_LIMIT_PER_MIN;

    let monthlyQuota: number | null = null;
    if (
      body?.monthlyQuota !== undefined &&
      body?.monthlyQuota !== null &&
      body?.monthlyQuota !== ""
    ) {
      const mq = Number(body.monthlyQuota);
      if (!Number.isFinite(mq) || mq < 1 || mq > 100_000_000) {
        return NextResponse.json(
          { error: "monthlyQuota must be between 1 and 100,000,000" },
          { status: 400 }
        );
      }
      monthlyQuota = Math.trunc(mq);
    }

    let expiresAt: Date | null = null;
    if (body?.expiresInDays !== undefined && body?.expiresInDays !== null && body?.expiresInDays !== "") {
      const days = Number(body.expiresInDays);
      if (!Number.isFinite(days) || days < 1 || days > 365) {
        return NextResponse.json(
          { error: "expiresInDays must be between 1 and 365" },
          { status: 400 }
        );
      }
      expiresAt = new Date(Date.now() + Math.trunc(days) * 86_400_000);
    }

    if (!atLeast(p.role, "admin")) {
      const activeCount = await prisma.apiKey.count({
        where: { userId: p.userId, revokedAt: null },
      });
      if (activeCount >= MAX_KEYS_PER_USER) {
        return NextResponse.json(
          { error: `Limit of ${MAX_KEYS_PER_USER} active API keys reached.` },
          { status: 409 }
        );
      }
    }

    const { raw, prefix, keyHash } = generateApiKey();
    const created = await prisma.apiKey.create({
      data: {
        userId: p.userId,
        name: name.slice(0, NAME_MAX),
        prefix,
        keyHash,
        scopes: scopeRes.scopes,
        rateLimitPerMin,
        monthlyQuota,
        expiresAt,
      },
      select: {
        id: true,
        name: true,
        prefix: true,
        scopes: true,
        rateLimitPerMin: true,
        monthlyQuota: true,
        expiresAt: true,
        createdAt: true,
      },
    });

    await audit(p, "api_key.create", created.id, {
      name: created.name,
      scopes: created.scopes,
      rateLimitPerMin,
    });

    return NextResponse.json({ apiKey: created, rawKey: raw }, { status: 201 });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "error" },
      { status }
    );
  }
}
