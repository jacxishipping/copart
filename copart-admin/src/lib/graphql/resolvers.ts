import "server-only";
import { randomBytes } from "node:crypto";
import { GraphQLError, GraphQLScalarType, Kind, type ValueNode } from "graphql";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/auth";
import type { ApiPrincipal, ApiScope } from "@/lib/api-auth";
import {
  PAGE_MAX,
  buildLotOrderBy,
  buildLotWhere,
  dateRange,
  isValidLotNumber,
} from "@/lib/lot-query";
import {
  computeYearBand,
  validateBatchLotNumbers,
  validateVinParam,
} from "@/lib/v1-validators";
import { decodeVinWithCache } from "@/lib/vin-decoder";
import { evaluateAlerts } from "@/lib/alerts";
import {
  WEBHOOK_EVENTS,
  deliverWithRetry,
  isSafeWebhookUrl,
  isWebhookEvent,
  isWebhookKind,
  maskUrl,
} from "@/lib/notify";
import {
  JOB_DEFS,
  cancelRun,
  enqueue,
  hasActiveRun,
  isJobName,
  parseRefreshLotNumbers,
  parseStatesFilter,
  parseYardsFilter,
  recentRuns,
} from "@/lib/jobs";
import { estimateCopartCost } from "../../../shared/copart-fees.mjs";
import type { GraphQLLoaders } from "./loaders";

export type GraphQLContext = {
  principal: ApiPrincipal | null;
  loaders: GraphQLLoaders;
  requestId: string;
};

function requireScope(ctx: GraphQLContext, scope: ApiScope): ApiPrincipal {
  if (!ctx.principal) {
    throw new GraphQLError(
      "Authentication required. Pass 'Authorization: Bearer <apiKey>' or 'X-API-Key', or sign in.",
      { extensions: { code: "UNAUTHORIZED", http: { status: 401 } } }
    );
  }
  if (!ctx.principal.scopes.includes(scope)) {
    throw new GraphQLError(`This operation requires '${scope}' scope.`, {
      extensions: { code: "INSUFFICIENT_SCOPE", http: { status: 403 } },
    });
  }
  return ctx.principal;
}

function badInput(message: string, code = "BAD_USER_INPUT"): never {
  throw new GraphQLError(message, {
    extensions: { code, http: { status: 400 } },
  });
}

function notFound(message: string, code = "NOT_FOUND"): never {
  throw new GraphQLError(message, {
    extensions: { code, http: { status: 404 } },
  });
}

function isoDate(v: unknown): string | null {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString();
  return String(v);
}

function parseLiteral(ast: ValueNode): unknown {
  switch (ast.kind) {
    case Kind.STRING:
    case Kind.BOOLEAN:
      return ast.value;
    case Kind.INT:
      return parseInt(ast.value, 10);
    case Kind.FLOAT:
      return parseFloat(ast.value);
    case Kind.NULL:
      return null;
    case Kind.LIST:
      return ast.values.map(parseLiteral);
    case Kind.OBJECT: {
      const obj: Record<string, unknown> = {};
      for (const f of ast.fields) obj[f.name.value] = parseLiteral(f.value);
      return obj;
    }
    default:
      return null;
  }
}

export const JSONScalar = new GraphQLScalarType({
  name: "JSON",
  description: "Arbitrary JSON value",
  serialize: (v) => v,
  parseValue: (v) => v,
  parseLiteral,
});

function filterInputToParams(
  filter: Record<string, unknown> | null | undefined,
  sort?: string | null
): URLSearchParams {
  const params = new URLSearchParams();
  if (sort) params.set("sort", sort);
  if (!filter) return params;
  for (const [k, v] of Object.entries(filter)) {
    if (v === undefined || v === null) continue;
    if (Array.isArray(v)) {
      for (const item of v) {
        if (item !== undefined && item !== null && String(item).trim()) {
          params.append(k, String(item).trim());
        }
      }
    } else if (typeof v === "boolean") {
      if (v) params.set(k, "1");
    } else if (String(v).trim() !== "") {
      params.set(k, String(v).trim());
    }
  }
  return params;
}

function lotExtra(lot: Record<string, unknown>): Record<string, unknown> {
  return lot.extra && typeof lot.extra === "object" && !Array.isArray(lot.extra)
    ? (lot.extra as Record<string, unknown>)
    : {};
}

async function queryLotsPage(args: {
  where: Record<string, unknown>;
  sort?: string | null;
  dir?: string | null;
  page?: number | null;
  perPage?: number | null;
  cursor?: string | null;
}) {
  const page = Math.max(1, Math.trunc(args.page ?? 1));
  const perPage = Math.min(PAGE_MAX, Math.max(1, Math.trunc(args.perPage ?? 50)));
  const { orderBy } = buildLotOrderBy(args.sort ?? "scrapedAt", args.dir ?? "desc");
  const fullOrder = [...(orderBy as unknown[]), { lotNumber: "asc" }] as never;
  const cursorParam = (args.cursor ?? "").trim();

  if (cursorParam) {
    const rows = await prisma.lot.findMany({
      where: args.where as never,
      orderBy: fullOrder,
      cursor: { lotNumber: cursorParam },
      skip: 1,
      take: perPage + 1,
    });
    const hasMore = rows.length > perPage;
    const items = hasMore ? rows.slice(0, perPage) : rows;
    return {
      items,
      total: null,
      page: null,
      perPage,
      pages: null,
      hasMore,
      nextCursor: hasMore && items.length ? items[items.length - 1].lotNumber : null,
    };
  }

  const [total, items] = await Promise.all([
    prisma.lot.count({ where: args.where as never }),
    prisma.lot.findMany({
      where: args.where as never,
      orderBy: fullOrder,
      skip: (page - 1) * perPage,
      take: perPage,
    }),
  ]);
  const pages = Math.max(1, Math.ceil(total / perPage));
  return {
    items,
    total,
    page,
    perPage,
    pages,
    hasMore: page < pages,
    nextCursor: page < pages && items.length ? items[items.length - 1].lotNumber : null,
  };
}

async function getWorkerStatus() {
  const hb = await prisma.workerHeartbeat
    .findUnique({ where: { id: "default" } })
    .catch(() => null);
  const online = Boolean(hb) && Date.now() - hb!.lastSeenAt.getTime() < 60_000;
  return hb
    ? {
        online,
        status: online ? hb.status : "offline",
        currentJobName: online ? hb.currentJobName : null,
        currentRunId: online ? hb.currentRunId : null,
        hostname: hb.hostname,
        lastSeenAt: hb.lastSeenAt.toISOString(),
      }
    : {
        online: false,
        status: "offline",
        currentJobName: null,
        currentRunId: null,
        hostname: null,
        lastSeenAt: null,
      };
}

function shapeWebhook(w: {
  id: string;
  kind: string;
  url: string;
  chatId: string | null;
  secret: string | null;
  events: string[];
  enabled: boolean;
  createdAt: Date;
}) {
  return {
    id: w.id,
    kind: w.kind,
    url: maskUrl(w.url),
    chatId: w.chatId,
    hasSecret: Boolean(w.secret),
    events: w.events,
    enabled: w.enabled,
    createdAt: w.createdAt.toISOString(),
  };
}

function shapeJobRun(r: Record<string, unknown>) {
  return {
    ...r,
    startedAt: isoDate(r.startedAt),
    finishedAt: isoDate(r.finishedAt),
    createdAt: isoDate(r.createdAt) ?? new Date().toISOString(),
  };
}

function quantile(sorted: number[], p: number): number | null {
  if (!sorted.length) return null;
  return Math.round(sorted[Math.floor((sorted.length - 1) * p)] * 100) / 100;
}

function avg(nums: number[]): number | null {
  if (!nums.length) return null;
  return Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 100) / 100;
}

export const resolvers = {
  JSON: JSONScalar,

  Query: {
    health: async () => {
      const [lots, sales, agg, worker] = await Promise.all([
        prisma.lot.count(),
        prisma.sale.count(),
        prisma.lot.aggregate({ _max: { scrapedAt: true } }),
        getWorkerStatus(),
      ]);
      return {
        status: "ok",
        version: "1.0.0",
        db: "connected",
        catalog: { lots, sales, lastScraped: isoDate(agg._max.scrapedAt) },
        worker,
        time: new Date().toISOString(),
      };
    },

    lots: async (
      _: unknown,
      args: {
        filter?: Record<string, unknown>;
        sort?: string;
        dir?: string;
        page?: number;
        perPage?: number;
        cursor?: string;
      },
      ctx: GraphQLContext
    ) => {
      requireScope(ctx, "read");
      const params = filterInputToParams(args.filter, args.sort);
      const where = buildLotWhere(params);
      return queryLotsPage({
        where,
        sort: args.sort,
        dir: args.dir,
        page: args.page,
        perPage: args.perPage,
        cursor: args.cursor,
      });
    },

    lot: async (_: unknown, args: { lotNumber: string }, ctx: GraphQLContext) => {
      requireScope(ctx, "read");
      return prisma.lot.findUnique({ where: { lotNumber: args.lotNumber.trim() } });
    },

    lotsBatch: async (_: unknown, args: { lotNumbers: string[] }, ctx: GraphQLContext) => {
      requireScope(ctx, "read");
      const parsed = validateBatchLotNumbers(args.lotNumbers);
      if (!parsed.ok) badInput(parsed.message, "INVALID_LOT_NUMBERS");
      const rows = await prisma.lot.findMany({
        where: { lotNumber: { in: parsed.lotNumbers } },
      });
      const byId = new Map(rows.map((r) => [r.lotNumber, r]));
      return parsed.lotNumbers.map((ln) => byId.get(ln)).filter(Boolean);
    },

    lotsByVin: async (_: unknown, args: { vin: string }, ctx: GraphQLContext) => {
      requireScope(ctx, "read");
      const parsed = validateVinParam(args.vin);
      if (!parsed.ok) badInput(parsed.message, "INVALID_VIN");
      const where = parsed.isExact
        ? { vin: { equals: parsed.vin, mode: "insensitive" as const } }
        : { vin: { startsWith: parsed.vin, mode: "insensitive" as const } };
      return prisma.lot.findMany({
        where,
        orderBy: [{ scrapedAt: { sort: "desc", nulls: "last" } }],
        take: 50,
      });
    },

    vinDecode: async (
      _: unknown,
      args: { vin: string; refresh?: boolean },
      ctx: GraphQLContext
    ) => {
      requireScope(ctx, "read");
      const parsed = validateVinParam(args.vin);
      if (!parsed.ok) badInput(parsed.message, "INVALID_VIN");
      const decoded = await decodeVinWithCache(parsed.vin, Boolean(args.refresh));
      return {
        ...decoded,
        recalls: Array.isArray(decoded.recalls) ? decoded.recalls : [],
        fetchedAt: isoDate(decoded.fetchedAt) ?? new Date().toISOString(),
      };
    },

    deals: async (
      _: unknown,
      args: { filter?: Record<string, unknown>; page?: number; perPage?: number },
      ctx: GraphQLContext
    ) => {
      requireScope(ctx, "read");
      const f = args.filter ?? {};
      const page = Math.max(1, Math.trunc(args.page ?? 1));
      const perPage = Math.min(100, Math.max(1, Math.trunc(args.perPage ?? 25)));
      const minDiscountPct = Math.max(0, Math.min(95, Number(f.minDiscountPct ?? 25)));
      const minRetail = Math.max(1000, Number(f.minRetail ?? 5000));
      const maxBid = Number(f.maxBid ?? 0);
      const shipping = Math.max(0, Number(f.shipping ?? 0));

      const where: Record<string, unknown> = {
        retailValue: { gte: minRetail },
        currentBid: { gt: 0, ...(maxBid > 0 ? { lte: maxBid } : {}) },
        soldPrice: null,
      };
      if (typeof f.make === "string" && f.make.trim()) {
        where.make = { equals: f.make.trim(), mode: "insensitive" };
      }
      if (typeof f.state === "string" && f.state.trim()) {
        where.yardState = { equals: f.state.trim(), mode: "insensitive" };
      }
      if (typeof f.damage === "string" && f.damage.trim()) {
        where.damage = { equals: f.damage.trim(), mode: "insensitive" };
      }

      const candidates = await prisma.lot.findMany({
        where: where as never,
        orderBy: [{ retailValue: { sort: "desc", nulls: "last" } }],
        take: 500,
      });

      const scored = candidates
        .map((lot) => {
          const est = estimateCopartCost({
            bid: lot.currentBid ?? 0,
            retailValue: lot.retailValue,
            titleType: lot.titleType,
            shipping,
          });
          const discountPct = est.discountPct ?? 0;
          const runsBonus = /runs and drives/i.test(lot.condition ?? "") ? 12 : 0;
          const keysBonus = /^yes$/i.test(lot.keysPresent ?? "") ? 5 : 0;
          const score = Math.max(
            0,
            Math.min(100, Math.round(discountPct * 0.9 + runsBonus + keysBonus))
          );
          return {
            lot,
            deal: {
              score,
              discountPct,
              estimatedEquity: est.estimatedEquity,
              totalOutTheDoor: est.totalOutTheDoor,
              totalCopartFees: est.totalCopartFees,
              recommendedMaxBid: est.recommendedMaxBid,
            },
          };
        })
        .filter((x) => x.deal.discountPct >= minDiscountPct)
        .sort(
          (a, b) =>
            b.deal.score - a.deal.score ||
            (b.deal.estimatedEquity ?? 0) - (a.deal.estimatedEquity ?? 0)
        );

      const total = scored.length;
      return {
        items: scored.slice((page - 1) * perPage, page * perPage),
        total,
        page,
        perPage,
        pages: Math.max(1, Math.ceil(total / perPage)),
      };
    },

    marketComps: async (
      _: unknown,
      args: {
        make: string;
        model: string;
        year?: number;
        yearDelta?: number;
        damage?: string;
        limit?: number;
      },
      ctx: GraphQLContext
    ) => {
      requireScope(ctx, "read");
      const make = args.make.trim();
      const model = args.model.trim();
      if (!make || !model) badInput("make and model are required.");
      const yearDelta = Math.min(10, Math.max(0, args.yearDelta ?? 2));
      const yearBand = args.year ? computeYearBand(String(args.year), yearDelta) : null;
      const limit = Math.min(50, Math.max(1, args.limit ?? 15));

      const where: Record<string, unknown> = {
        make: { equals: make, mode: "insensitive" },
        model: { equals: model, mode: "insensitive" },
        ...(yearBand ? { year: yearBand } : {}),
        ...(args.damage?.trim()
          ? { damage: { equals: args.damage.trim(), mode: "insensitive" } }
          : {}),
      };

      const rows = await prisma.lot.findMany({
        where: where as never,
        orderBy: [{ scrapedAt: { sort: "desc", nulls: "last" } }],
        take: 500,
      });

      const bids = rows
        .map((r) => r.currentBid)
        .filter((v): v is number => typeof v === "number" && v > 0)
        .sort((a, b) => a - b);
      const soldPrices = rows
        .map((r) => r.soldPrice)
        .filter((v): v is number => typeof v === "number" && v > 0)
        .sort((a, b) => a - b);
      const retails = rows
        .map((r) => r.retailValue)
        .filter((v): v is number => typeof v === "number" && v > 0);

      return {
        make,
        model,
        year: args.year ?? null,
        damage: args.damage?.trim() || null,
        stats: {
          sampleSize: rows.length,
          activeWithBids: bids.length,
          soldCount: soldPrices.length,
          avgCurrentBid: avg(bids),
          medianCurrentBid: quantile(bids, 0.5),
          p25CurrentBid: quantile(bids, 0.25),
          p75CurrentBid: quantile(bids, 0.75),
          avgSoldPrice: avg(soldPrices),
          medianSoldPrice: quantile(soldPrices, 0.5),
          avgRetailValue: avg(retails),
        },
        comps: rows.slice(0, limit),
      };
    },

    sales: async (
      _: unknown,
      args: {
        state?: string;
        yard?: string;
        status?: string;
        q?: string;
        dateFrom?: string;
        dateTo?: string;
        sort?: string;
        dir?: string;
        page?: number;
        perPage?: number;
      },
      ctx: GraphQLContext
    ) => {
      requireScope(ctx, "read");
      const page = Math.max(1, Math.trunc(args.page ?? 1));
      const perPage = Math.min(200, Math.max(1, Math.trunc(args.perPage ?? 50)));
      const where: Record<string, unknown> = {};
      if (args.state?.trim()) where.state = { equals: args.state.trim(), mode: "insensitive" };
      if (args.yard?.trim()) where.yardNumber = { equals: args.yard.trim(), mode: "insensitive" };
      if (args.status?.trim()) where.saleStatus = { equals: args.status.trim(), mode: "insensitive" };
      const dates = dateRange(args.dateFrom ?? null, args.dateTo ?? null);
      if (dates) where.saleDate = dates;
      if (args.q?.trim()) {
        const s = args.q.trim();
        where.OR = [
          { id: { contains: s, mode: "insensitive" } },
          { yardName: { contains: s, mode: "insensitive" } },
          { state: { contains: s, mode: "insensitive" } },
        ];
      }

      const validSort = new Set(["saleDate", "inventoryCount", "yardName", "state", "scrapedAt"]);
      const sort = validSort.has(args.sort ?? "") ? (args.sort as string) : "saleDate";
      const dir = args.dir === "desc" ? "desc" : "asc";

      const [total, rows] = await Promise.all([
        prisma.sale.count({ where: where as never }),
        prisma.sale.findMany({
          where: where as never,
          orderBy: [{ [sort]: { sort: dir, nulls: "last" } }] as never,
          skip: (page - 1) * perPage,
          take: perPage,
          include: { _count: { select: { lots: true } } },
        }),
      ]);

      return {
        items: rows.map(({ _count, ...rest }) => ({
          ...rest,
          lotCount: _count.lots,
          scrapedAt: isoDate(rest.scrapedAt),
        })),
        total,
        page,
        perPage,
        pages: Math.max(1, Math.ceil(total / perPage)),
      };
    },

    sale: async (_: unknown, args: { id: string }, ctx: GraphQLContext) => {
      requireScope(ctx, "read");
      return ctx.loaders.saleById.load(args.id);
    },

    yards: async (_: unknown, args: { state?: string; q?: string }, ctx: GraphQLContext) => {
      requireScope(ctx, "read");
      const stateFilter = (args.state ?? "").trim().toUpperCase();
      const search = (args.q ?? "").trim().toLowerCase();

      const [lotGroups, saleGroups] = await Promise.all([
        prisma.lot.groupBy({
          by: ["yard", "yardName", "yardState"],
          where: {
            yard: { not: null },
            ...(stateFilter
              ? { yardState: { equals: stateFilter, mode: "insensitive" } }
              : {}),
          },
          _count: { _all: true },
          _avg: { currentBid: true },
        }),
        prisma.sale.groupBy({
          by: ["yardNumber"],
          where: { yardNumber: { not: null } },
          _count: { _all: true },
        }),
      ]);

      const salesByYard = new Map(
        saleGroups.filter((s) => s.yardNumber).map((s) => [s.yardNumber!, s._count._all])
      );
      const merged = new Map<
        string,
        {
          yard: string;
          yardName: string | null;
          yardState: string | null;
          lotCount: number;
          salesCount: number;
          bidSum: number;
          bidCnt: number;
        }
      >();
      for (const g of lotGroups) {
        const y = (g.yard ?? "").trim();
        if (!y) continue;
        const cur = merged.get(y);
        const cnt = g._count._all;
        const b = g._avg.currentBid ?? 0;
        if (!cur) {
          merged.set(y, {
            yard: y,
            yardName: g.yardName ?? null,
            yardState: g.yardState ?? null,
            lotCount: cnt,
            salesCount: salesByYard.get(y) ?? 0,
            bidSum: b * cnt,
            bidCnt: g._avg.currentBid !== null ? cnt : 0,
          });
        } else {
          cur.lotCount += cnt;
          if (!cur.yardName && g.yardName) cur.yardName = g.yardName;
          if (!cur.yardState && g.yardState) cur.yardState = g.yardState;
          if (g._avg.currentBid !== null) {
            cur.bidSum += b * cnt;
            cur.bidCnt += cnt;
          }
        }
      }
      let out = [...merged.values()].map((y) => ({
        yard: y.yard,
        yardName: y.yardName,
        yardState: y.yardState,
        lotCount: y.lotCount,
        salesCount: y.salesCount,
        avgCurrentBid: y.bidCnt > 0 ? Math.round((y.bidSum / y.bidCnt) * 100) / 100 : null,
      }));
      if (search) {
        out = out.filter(
          (y) =>
            y.yard.toLowerCase().includes(search) ||
            (y.yardName ?? "").toLowerCase().includes(search) ||
            (y.yardState ?? "").toLowerCase().includes(search)
        );
      }
      return out.sort((a, b) => b.lotCount - a.lotCount);
    },

    makes: async (_: unknown, args: { q?: string }, ctx: GraphQLContext) => {
      requireScope(ctx, "read");
      const search = (args.q ?? "").trim().toLowerCase();
      const groups = await prisma.lot.groupBy({
        by: ["make"],
        where: { make: { not: null } },
        _count: { _all: true },
        _avg: { currentBid: true },
      });
      return groups
        .filter((g) => g.make && (!search || g.make.toLowerCase().includes(search)))
        .map((g) => ({
          make: g.make as string,
          lotCount: g._count._all,
          avgCurrentBid:
            g._avg.currentBid !== null ? Math.round(g._avg.currentBid * 100) / 100 : null,
        }))
        .sort((a, b) => b.lotCount - a.lotCount);
    },

    models: async (_: unknown, args: { make: string; q?: string }, ctx: GraphQLContext) => {
      requireScope(ctx, "read");
      const search = (args.q ?? "").trim().toLowerCase();
      const groups = await prisma.lot.groupBy({
        by: ["model"],
        where: {
          make: { equals: args.make.trim(), mode: "insensitive" },
          model: { not: null },
        },
        _count: { _all: true },
        _avg: { currentBid: true },
        _min: { year: true },
        _max: { year: true },
      });
      return groups
        .filter((g) => g.model && (!search || g.model.toLowerCase().includes(search)))
        .map((g) => ({
          model: g.model as string,
          lotCount: g._count._all,
          avgCurrentBid:
            g._avg.currentBid !== null ? Math.round(g._avg.currentBid * 100) / 100 : null,
          yearMin: g._min.year ?? null,
          yearMax: g._max.year ?? null,
        }))
        .sort((a, b) => b.lotCount - a.lotCount);
    },

    facets: async (_: unknown, __: unknown, ctx: GraphQLContext) => {
      requireScope(ctx, "read");
      const toFacet = <K extends string>(
        rows: (Record<K, string | null> & { _count: { _all: number } })[],
        key: K
      ) =>
        rows
          .filter((r) => r[key] !== null && r[key] !== "")
          .map((r) => ({ value: r[key] as string, count: r._count._all }))
          .sort((a, b) => b.count - a.count);

      const [make, damage, saleStatus, yardState, fuel, drive, titleType, condition] =
        await Promise.all([
          prisma.lot.groupBy({ by: ["make"], _count: { _all: true }, where: { make: { not: null } } }),
          prisma.lot.groupBy({ by: ["damage"], _count: { _all: true }, where: { damage: { not: null } } }),
          prisma.lot.groupBy({ by: ["saleStatus"], _count: { _all: true }, where: { saleStatus: { not: null } } }),
          prisma.lot.groupBy({ by: ["yardState"], _count: { _all: true }, where: { yardState: { not: null } } }),
          prisma.lot.groupBy({ by: ["fuel"], _count: { _all: true }, where: { fuel: { not: null } } }),
          prisma.lot.groupBy({ by: ["drive"], _count: { _all: true }, where: { drive: { not: null } } }),
          prisma.lot.groupBy({ by: ["titleType"], _count: { _all: true }, where: { titleType: { not: null } } }),
          prisma.lot.groupBy({ by: ["condition"], _count: { _all: true }, where: { condition: { not: null } } }),
        ]);

      const bands = [
        { label: "0 (not actual)", min: 0, max: 0 },
        { label: "1–25k", min: 1, max: 25_000 },
        { label: "25k–50k", min: 25_001, max: 50_000 },
        { label: "50k–100k", min: 50_001, max: 100_000 },
        { label: "100k–150k", min: 100_001, max: 150_000 },
        { label: "150k+", min: 150_001, max: 10_000_000 },
      ];
      const bandCounts = await Promise.all(
        bands.map((b) =>
          prisma.lot.count({ where: { odometerMiles: { gte: b.min, lte: b.max } } })
        )
      );

      return {
        make: toFacet(make, "make"),
        damage: toFacet(damage, "damage"),
        saleStatus: toFacet(saleStatus, "saleStatus"),
        yardState: toFacet(yardState, "yardState"),
        fuel: toFacet(fuel, "fuel"),
        drive: toFacet(drive, "drive"),
        titleType: toFacet(titleType, "titleType"),
        condition: toFacet(condition, "condition"),
        mileage: bands.map((b, i) => ({
          value: `${b.min}-${b.max}`,
          label: b.label,
          count: bandCounts[i],
        })),
        generatedAt: new Date().toISOString(),
      };
    },

    stats: async (_: unknown, __: unknown, ctx: GraphQLContext) => {
      requireScope(ctx, "read");
      const [lots, sales, enriched, withImages, agg, yardsList, topMakeRows, topStateRows] =
        await Promise.all([
          prisma.lot.count(),
          prisma.sale.count(),
          prisma.lot.count({ where: { detailEnriched: 1 } }),
          prisma.lot.count({ where: { imageCount: { gt: 0 } } }),
          prisma.lot.aggregate({
            _sum: { currentBid: true },
            _avg: { currentBid: true },
            _max: { scrapedAt: true },
          }),
          prisma.lot.findMany({
            where: { yard: { not: null } },
            distinct: ["yard"],
            select: { yard: true },
          }),
          prisma.lot.groupBy({
            by: ["make"],
            where: { make: { not: null } },
            _count: { _all: true },
            orderBy: { _count: { make: "desc" } },
            take: 10,
          }),
          prisma.lot.groupBy({
            by: ["yardState"],
            where: { yardState: { not: null } },
            _count: { _all: true },
            orderBy: { _count: { yardState: "desc" } },
            take: 10,
          }),
        ]);
      const denom = lots || 1;
      return {
        lots,
        sales,
        yards: yardsList.length,
        enriched,
        withImages,
        sumCurrentBid: agg._sum.currentBid ?? 0,
        avgCurrentBid:
          agg._avg.currentBid !== null ? Math.round(agg._avg.currentBid * 100) / 100 : null,
        lastScraped: isoDate(agg._max.scrapedAt),
        coverage: {
          imagesPct: +(100 * (withImages / denom)).toFixed(1),
          enrichedPct: +(100 * (enriched / denom)).toFixed(1),
        },
        topMakes: topMakeRows
          .filter((r) => r.make)
          .map((r) => ({ value: r.make as string, count: r._count._all })),
        topStates: topStateRows
          .filter((r) => r.yardState)
          .map((r) => ({ value: r.yardState as string, count: r._count._all })),
      };
    },

    watches: async (_: unknown, __: unknown, ctx: GraphQLContext) => {
      const p = requireScope(ctx, "read");
      const rows = await prisma.watch.findMany({
        where: { userId: p.userId },
        orderBy: { createdAt: "desc" },
        take: 500,
        include: { lot: true },
      });
      return rows.map((w) => ({
        ...w,
        createdAt: w.createdAt.toISOString(),
        belowTarget:
          w.targetPrice !== null &&
          w.lot.currentBid !== null &&
          w.lot.currentBid !== undefined &&
          w.lot.currentBid <= w.targetPrice,
      }));
    },

    savedSearches: async (_: unknown, __: unknown, ctx: GraphQLContext) => {
      const p = requireScope(ctx, "read");
      const rows = await prisma.savedSearch.findMany({
        where: { userId: p.userId },
        orderBy: { createdAt: "desc" },
        take: 50,
      });
      return rows.map((s) => ({
        ...s,
        createdAt: s.createdAt.toISOString(),
        updatedAt: s.updatedAt.toISOString(),
      }));
    },

    alerts: async (
      _: unknown,
      args: { limit?: number; unsentOnly?: boolean },
      ctx: GraphQLContext
    ) => {
      const p = requireScope(ctx, "read");
      const take = Math.min(100, Math.max(1, args.limit ?? 30));
      const rows = await prisma.alert.findMany({
        where: { userId: p.userId, ...(args.unsentOnly ? { sentAt: null } : {}) },
        orderBy: { createdAt: "desc" },
        take,
      });
      return rows.map((a) => ({
        ...a,
        sentAt: isoDate(a.sentAt),
        createdAt: a.createdAt.toISOString(),
      }));
    },

    webhooks: async (_: unknown, __: unknown, ctx: GraphQLContext) => {
      const p = requireScope(ctx, "read");
      const hooks = await prisma.webhook.findMany({
        where: { userId: p.userId },
        orderBy: { createdAt: "desc" },
      });
      return hooks.map(shapeWebhook);
    },

    jobs: async (_: unknown, args: { limit?: number }, ctx: GraphQLContext) => {
      requireScope(ctx, "read");
      const take = Math.min(100, Math.max(1, args.limit ?? 40));
      const [runs, schedules, worker] = await Promise.all([
        recentRuns(take),
        prisma.job.findMany({ orderBy: { name: "asc" } }),
        getWorkerStatus(),
      ]);
      return {
        worker,
        schedules: schedules.map((s) => ({
          ...s,
          lastRunAt: isoDate(s.lastRunAt),
        })),
        runs: runs.map((r) => shapeJobRun(r as unknown as Record<string, unknown>)),
      };
    },

    jobRun: async (_: unknown, args: { id: string }, ctx: GraphQLContext) => {
      requireScope(ctx, "read");
      const run = await prisma.jobRun.findUnique({ where: { id: args.id } });
      return run ? shapeJobRun(run as unknown as Record<string, unknown>) : null;
    },
  },

  Mutation: {
    upsertWatch: async (
      _: unknown,
      args: { lotNumber: string; targetPrice?: number | null; note?: string | null },
      ctx: GraphQLContext
    ) => {
      const p = requireScope(ctx, "write");
      const lotNumber = args.lotNumber.trim();
      const lot = await prisma.lot.findUnique({ where: { lotNumber } });
      if (!lot) notFound(`Lot ${lotNumber} not found.`, "LOT_NOT_FOUND");
      if (args.targetPrice !== undefined && args.targetPrice !== null && args.targetPrice < 0) {
        badInput("targetPrice must be >= 0.");
      }
      const watch = await prisma.watch.upsert({
        where: { userId_lotNumber: { userId: p.userId, lotNumber } },
        create: {
          userId: p.userId,
          lotNumber,
          note: args.note ? args.note.slice(0, 500) : null,
          targetPrice: args.targetPrice ?? null,
        },
        update: {
          note: args.note !== undefined ? (args.note ? args.note.slice(0, 500) : null) : undefined,
          targetPrice: args.targetPrice !== undefined ? args.targetPrice : undefined,
        },
        include: { lot: true },
      });
      await audit(
        { userId: p.userId, email: p.email, role: p.role, sessionId: p.apiKeyId ?? "session" },
        "gql.watch.upsert",
        lotNumber
      );
      return {
        ...watch,
        createdAt: watch.createdAt.toISOString(),
        belowTarget:
          watch.targetPrice !== null &&
          watch.lot.currentBid !== null &&
          watch.lot.currentBid <= watch.targetPrice,
      };
    },

    deleteWatch: async (_: unknown, args: { lotNumber: string }, ctx: GraphQLContext) => {
      const p = requireScope(ctx, "write");
      const res = await prisma.watch.deleteMany({
        where: { userId: p.userId, lotNumber: args.lotNumber.trim() },
      });
      if (res.count === 0) notFound(`Watch for lot ${args.lotNumber} not found.`);
      return true;
    },

    createSavedSearch: async (
      _: unknown,
      args: { name: string; filters: unknown; alertsOn?: boolean },
      ctx: GraphQLContext
    ) => {
      const p = requireScope(ctx, "write");
      const name = args.name.trim();
      if (!name) badInput("name is required.");
      const count = await prisma.savedSearch.count({ where: { userId: p.userId } });
      if (count >= 50) badInput("Limit of 50 saved searches reached.", "LIMIT_EXCEEDED");
      const created = await prisma.savedSearch.create({
        data: {
          userId: p.userId,
          name: name.slice(0, 80),
          filters: (args.filters && typeof args.filters === "object" ? args.filters : {}) as never,
          alertsOn: Boolean(args.alertsOn),
        },
      });
      return {
        ...created,
        createdAt: created.createdAt.toISOString(),
        updatedAt: created.updatedAt.toISOString(),
      };
    },

    updateSavedSearch: async (
      _: unknown,
      args: { id: string; name?: string; filters?: unknown; alertsOn?: boolean },
      ctx: GraphQLContext
    ) => {
      const p = requireScope(ctx, "write");
      const existing = await prisma.savedSearch.findFirst({
        where: { id: args.id, userId: p.userId },
      });
      if (!existing) notFound(`Saved search ${args.id} not found.`);
      const updated = await prisma.savedSearch.update({
        where: { id: args.id },
        data: {
          ...(args.name !== undefined ? { name: args.name.trim().slice(0, 80) } : {}),
          ...(args.filters !== undefined ? { filters: args.filters as never } : {}),
          ...(args.alertsOn !== undefined ? { alertsOn: args.alertsOn } : {}),
        },
      });
      return {
        ...updated,
        createdAt: updated.createdAt.toISOString(),
        updatedAt: updated.updatedAt.toISOString(),
      };
    },

    deleteSavedSearch: async (_: unknown, args: { id: string }, ctx: GraphQLContext) => {
      const p = requireScope(ctx, "write");
      const res = await prisma.savedSearch.deleteMany({
        where: { id: args.id, userId: p.userId },
      });
      if (res.count === 0) notFound(`Saved search ${args.id} not found.`);
      return true;
    },

    evaluateAlerts: async (_: unknown, __: unknown, ctx: GraphQLContext) => {
      const p = requireScope(ctx, "write");
      return evaluateAlerts(prisma as never, deliverWithRetry as never, {
        onlyUserId: p.userId,
        via: `gql-${p.userId}`,
      });
    },

    createWebhook: async (
      _: unknown,
      args: {
        kind: string;
        url: string;
        chatId?: string | null;
        secret?: string | null;
        generateSecret?: boolean;
        events?: string[] | null;
      },
      ctx: GraphQLContext
    ) => {
      const p = requireScope(ctx, "write");
      if (!isWebhookKind(args.kind)) badInput("Invalid webhook kind.");
      if (!isSafeWebhookUrl(args.url.trim())) {
        badInput("Webhook URL must be a public http(s) URL.");
      }
      if (args.kind === "telegram" && !args.chatId?.trim()) {
        badInput("Telegram webhooks require chatId.");
      }
      const events = args.events?.length ? args.events : ["watch_target", "search_match"];
      for (const ev of events) {
        if (!isWebhookEvent(ev)) {
          badInput(`Unknown event '${ev}'. Allowed: ${WEBHOOK_EVENTS.join(", ")}`);
        }
      }
      let secret: string | null = null;
      if (args.kind === "generic") {
        if (args.secret?.trim()) {
          if (args.secret.trim().length < 16) badInput("secret must be >= 16 characters.");
          secret = args.secret.trim().slice(0, 128);
        } else if (args.generateSecret) {
          secret = `whsec_${randomBytes(24).toString("base64url")}`;
        }
      }
      const created = await prisma.webhook.create({
        data: {
          userId: p.userId,
          kind: args.kind,
          url: args.url.trim().slice(0, 500),
          chatId: args.chatId?.trim() || null,
          secret,
          events,
          enabled: true,
        },
      });
      return { webhook: shapeWebhook(created), secret };
    },

    updateWebhook: async (
      _: unknown,
      args: { id: string; enabled?: boolean; events?: string[] },
      ctx: GraphQLContext
    ) => {
      const p = requireScope(ctx, "write");
      const existing = await prisma.webhook.findFirst({
        where: { id: args.id, userId: p.userId },
      });
      if (!existing) notFound(`Webhook ${args.id} not found.`);
      if (args.events) {
        for (const ev of args.events) {
          if (!isWebhookEvent(ev)) badInput(`Unknown event '${ev}'.`);
        }
      }
      const updated = await prisma.webhook.update({
        where: { id: args.id },
        data: {
          ...(args.enabled !== undefined ? { enabled: args.enabled } : {}),
          ...(args.events ? { events: args.events } : {}),
        },
      });
      return shapeWebhook(updated);
    },

    deleteWebhook: async (_: unknown, args: { id: string }, ctx: GraphQLContext) => {
      const p = requireScope(ctx, "write");
      const res = await prisma.webhook.deleteMany({
        where: { id: args.id, userId: p.userId },
      });
      if (res.count === 0) notFound(`Webhook ${args.id} not found.`);
      return true;
    },

    testWebhook: async (_: unknown, args: { id: string }, ctx: GraphQLContext) => {
      const p = requireScope(ctx, "write");
      const hook = await prisma.webhook.findFirst({
        where: { id: args.id, userId: p.userId },
      });
      if (!hook) notFound(`Webhook ${args.id} not found.`);
      return deliverWithRetry(
        { kind: hook.kind as never, url: hook.url, chatId: hook.chatId, secret: hook.secret },
        "Copart GraphQL test webhook",
        "Delivery succeeded.",
        {
          event: "webhook_test",
          maxAttempts: 1,
          data: { webhookId: hook.id },
          onAttempt: async (info) => {
            await prisma.webhookDelivery
              .create({
                data: {
                  webhookId: hook.id,
                  event: "webhook_test",
                  status: info.ok ? "success" : "failed",
                  statusCode: info.status ?? null,
                  attempt: info.attempt,
                  durationMs: info.durationMs,
                  error: info.error ? String(info.error).slice(0, 300) : null,
                },
              })
              .catch(() => {});
          },
        }
      );
    },

    refreshLot: async (_: unknown, args: { lotNumber: string }, ctx: GraphQLContext) => {
      const p = requireScope(ctx, "jobs");
      const clean = args.lotNumber.trim();
      if (!isValidLotNumber(clean)) badInput("Lot number must be 5-12 digits.");
      const run = await enqueue("refresh", {
        trigger: "graphql",
        startedBy: p.userId,
        config: { lotNumbers: [clean] },
      });
      await audit(
        { userId: p.userId, email: p.email, role: p.role, sessionId: p.apiKeyId ?? "session" },
        "gql.lot.refresh",
        clean,
        { runId: run.id }
      );
      return shapeJobRun(run as unknown as Record<string, unknown>);
    },

    triggerJob: async (
      _: unknown,
      args: {
        job: string;
        maxLots?: number;
        maxYards?: number;
        yards?: string[];
        states?: string[];
        lotNumbers?: string[];
      },
      ctx: GraphQLContext
    ) => {
      const p = requireScope(ctx, "jobs");
      if (!isJobName(args.job)) {
        badInput(`job must be one of: ${Object.keys(JOB_DEFS).join(", ")}.`);
      }
      if (args.job !== "refresh" && (await hasActiveRun(args.job))) {
        throw new GraphQLError(`${JOB_DEFS[args.job].label} is already queued or running.`, {
          extensions: { code: "JOB_ALREADY_ACTIVE", http: { status: 409 } },
        });
      }
      const cfg: Record<string, unknown> = {};
      if (args.job === "refresh") {
        const parsed = parseRefreshLotNumbers(args.lotNumbers);
        if (!parsed.ok) badInput(parsed.error);
        cfg.lotNumbers = parsed.lotNumbers;
      } else {
        if (args.maxLots && args.maxLots > 0) cfg.maxLots = Math.min(args.maxLots, 500_000);
        if (args.maxYards && args.maxYards > 0) cfg.maxYards = Math.min(args.maxYards, 1000);
        if (args.yards?.length) {
          const y = parseYardsFilter(args.yards);
          if (!y.ok) badInput(y.error);
          cfg.yards = y.yards;
        }
        if (args.states?.length) {
          const s = parseStatesFilter(args.states);
          if (!s.ok) badInput(s.error);
          cfg.states = s.states;
        }
      }
      const run = await enqueue(args.job, {
        trigger: "graphql",
        startedBy: p.userId,
        config: cfg,
      });
      await audit(
        { userId: p.userId, email: p.email, role: p.role, sessionId: p.apiKeyId ?? "session" },
        "gql.job.start",
        args.job,
        cfg
      );
      return shapeJobRun(run as unknown as Record<string, unknown>);
    },

    cancelJob: async (_: unknown, args: { id: string }, ctx: GraphQLContext) => {
      const p = requireScope(ctx, "jobs");
      const res = await cancelRun(args.id, p.email);
      return res.count > 0;
    },
  },

  Lot: {
    detailEnriched: (lot: Record<string, unknown>) => Boolean(lot.detailEnriched),
    scrapedAt: (lot: Record<string, unknown>) => isoDate(lot.scrapedAt),
    soldAt: (lot: Record<string, unknown>) => isoDate(lot.soldAt),
    images: (lot: Record<string, unknown>) =>
      Array.isArray(lot.images) ? lot.images.map(String) : [],
    thumbnailUrl: (lot: Record<string, unknown>) =>
      Array.isArray(lot.images) && typeof lot.images[0] === "string" ? lot.images[0] : null,
    media: (lot: Record<string, unknown>) => {
      const ex = lotExtra(lot);
      return {
        images: Array.isArray(lot.images) ? lot.images.map(String) : [],
        thumbs: Array.isArray(ex.image_thumbs) ? ex.image_thumbs.map(String) : [],
        hires: Array.isArray(ex.image_hires) ? ex.image_hires.map(String) : [],
        types: Array.isArray(ex.image_types) ? ex.image_types.map(String) : [],
        engineVideo: Array.isArray(ex.engine_video) ? ex.engine_video.map(String) : [],
      };
    },
    announcements: (lot: Record<string, unknown>) => lotExtra(lot).announcements ?? null,
    announcementFlags: (lot: Record<string, unknown>) => {
      const ex = lotExtra(lot);
      return Array.isArray(ex.announcement_flags) ? ex.announcement_flags.map(String) : [];
    },
    damageReport: (lot: Record<string, unknown>) => {
      const ex = lotExtra(lot);
      return {
        panels: Array.isArray(ex.damage_details) ? ex.damage_details : [],
        groups: ex.damage_groups && typeof ex.damage_groups === "object" ? ex.damage_groups : {},
        crDamages: Array.isArray(ex.cr_damages) ? ex.cr_damages : [],
      };
    },
    reserveMet: (lot: Record<string, unknown>) => {
      const v = lotExtra(lot).reserve_met;
      return typeof v === "boolean" ? v : null;
    },
    lotSold: (lot: Record<string, unknown>) => {
      const v = lotExtra(lot).lot_sold;
      return typeof v === "boolean" ? v : null;
    },
    sale: async (lot: Record<string, unknown>, _: unknown, ctx: GraphQLContext) => {
      if (!lot.saleId) return null;
      return ctx.loaders.saleById.load(String(lot.saleId));
    },
    bids: async (
      lot: Record<string, unknown>,
      args: { limit?: number },
      ctx: GraphQLContext
    ) => {
      const all = await ctx.loaders.bidsByLot.load(String(lot.lotNumber));
      const take = Math.min(200, Math.max(1, args.limit ?? 20));
      return all.slice(0, take).map((b) => ({ ...b, ts: isoDate(b.ts) ?? "" }));
    },
    prices: async (
      lot: Record<string, unknown>,
      args: { limit?: number },
      ctx: GraphQLContext
    ) => {
      const all = await ctx.loaders.pricesByLot.load(String(lot.lotNumber));
      const take = Math.min(500, Math.max(1, args.limit ?? 100));
      return all.slice(-take).map((pt) => ({
        ...pt,
        observedAt: isoDate(pt.observedAt) ?? "",
      }));
    },
    priceSummary: async (lot: Record<string, unknown>, _: unknown, ctx: GraphQLContext) => {
      const points = await ctx.loaders.pricesByLot.load(String(lot.lotNumber));
      let min: number | null = null;
      let max: number | null = null;
      let first: number | null = null;
      let last: number | null = null;
      let lastObservedAt: string | null = null;
      for (const pt of points) {
        const b = Number(pt.currentBid);
        if (first === null) first = b;
        last = b;
        lastObservedAt = isoDate(pt.observedAt);
        if (min === null || b < min) min = b;
        if (max === null || b > max) max = b;
      }
      return {
        count: points.length,
        first,
        last,
        min,
        max,
        change: first !== null && last !== null ? last - first : null,
        lastObservedAt,
      };
    },
    estimate: (
      lot: Record<string, unknown>,
      args: { bid?: number; shipping?: number; targetMarginPct?: number }
    ) =>
      estimateCopartCost({
        bid: args.bid ?? Number(lot.currentBid ?? 0),
        retailValue: Number(lot.retailValue ?? 0) || null,
        titleType: lot.titleType ? String(lot.titleType) : null,
        shipping: args.shipping ?? 0,
        targetMarginPct: args.targetMarginPct ?? 35,
      }),
    buyNowEstimate: (
      lot: Record<string, unknown>,
      args: { shipping?: number; targetMarginPct?: number }
    ) => {
      const bn = Number(lot.buyNow ?? 0);
      if (!bn || bn <= 0) return null;
      return estimateCopartCost({
        bid: bn,
        retailValue: Number(lot.retailValue ?? 0) || null,
        titleType: lot.titleType ? String(lot.titleType) : null,
        shipping: args.shipping ?? 0,
        targetMarginPct: args.targetMarginPct ?? 35,
      });
    },
    similar: async (lot: Record<string, unknown>, args: { limit?: number }) => {
      if (!lot.make || !lot.model) return [];
      const take = Math.min(50, Math.max(1, args.limit ?? 10));
      const yearBand = computeYearBand(lot.year ? String(lot.year) : null, 2);
      return prisma.lot.findMany({
        where: {
          lotNumber: { not: String(lot.lotNumber) },
          make: { equals: String(lot.make), mode: "insensitive" },
          model: { equals: String(lot.model), mode: "insensitive" },
          ...(yearBand ? { year: yearBand } : {}),
        },
        orderBy: [{ scrapedAt: { sort: "desc", nulls: "last" } }],
        take,
      });
    },
    vinDecode: async (lot: Record<string, unknown>, args: { refresh?: boolean }) => {
      if (!lot.vin) return null;
      const parsed = validateVinParam(String(lot.vin));
      if (!parsed.ok) return null;
      const decoded = await decodeVinWithCache(parsed.vin, Boolean(args.refresh));
      return {
        ...decoded,
        recalls: Array.isArray(decoded.recalls) ? decoded.recalls : [],
        fetchedAt: isoDate(decoded.fetchedAt) ?? new Date().toISOString(),
      };
    },
  },

  Sale: {
    scrapedAt: (s: Record<string, unknown>) => isoDate(s.scrapedAt),
    lots: async (s: Record<string, unknown>, args: { page?: number; perPage?: number }) =>
      queryLotsPage({
        where: { saleId: String(s.id) },
        page: args.page,
        perPage: args.perPage,
      }),
  },

  Yard: {
    lots: async (y: Record<string, unknown>, args: { page?: number; perPage?: number }) =>
      queryLotsPage({
        where: { yard: { equals: String(y.yard), mode: "insensitive" } },
        page: args.page,
        perPage: args.perPage,
      }),
  },

  MakeStat: {
    models: async (m: Record<string, unknown>, args: { q?: string }, ctx: GraphQLContext) =>
      resolvers.Query.models(null, { make: String(m.make), q: args.q }, ctx),
  },

  Webhook: {
    deliveries: async (
      w: Record<string, unknown>,
      args: { limit?: number },
      ctx: GraphQLContext
    ) => {
      const all = await ctx.loaders.deliveriesByWebhook.load(String(w.id));
      const take = Math.min(100, Math.max(1, args.limit ?? 20));
      return all.slice(0, take).map((d) => ({
        ...d,
        createdAt: isoDate(d.createdAt) ?? "",
      }));
    },
  },
};
