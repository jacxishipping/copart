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

    const [keys, usage24h, recentLogs] = await Promise.all([
      prisma.apiKey.findMany({
        where: showAll ? {} : { userId: p.userId },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          userId: true,
          name: true,
          prefix: true,
          scopes: true,
          rateLimitPerMin: true,
          lastUsedAt: true,
          expiresAt: true,
          revokedAt: true,
          createdAt: true,
          user: { select: { email: true, role: true } },
        },
      }),
      prisma.apiRequestLog.groupBy({
        by: ["apiKeyId"],
        where: {
          apiKeyId: { not: null },
          createdAt: { gte: since24h },
          ...(showAll ? {} : { userId: p.userId }),
        },
        _count: { _all: true },
      }),
      prisma.apiRequestLog.findMany({
        where: showAll ? {} : { userId: p.userId },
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

    const counts = new Map<string, number>();
    for (const row of usage24h) {
      if (row.apiKeyId) counts.set(row.apiKeyId, row._count._all);
    }

    const now = Date.now();
    const formattedKeys = keys.map((k) => ({
      ...k,
      requests24h: counts.get(k.id) ?? 0,
      status: k.revokedAt
        ? "revoked"
        : k.expiresAt && k.expiresAt.getTime() <= now
          ? "expired"
          : "active",
    }));

    return NextResponse.json({
      keys: formattedKeys,
      allowedScopes: allowedScopesForRole(p.role),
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
        expiresAt,
      },
      select: {
        id: true,
        name: true,
        prefix: true,
        scopes: true,
        rateLimitPerMin: true,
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
