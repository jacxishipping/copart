import "server-only";
import { prisma } from "./db";
import type { ApiPrincipal } from "./api-auth";
import { LOT_SUMMARY_SELECT, serializeLotDetail, serializeLotSummary } from "./api-v1";
import { buildLotOrderBy, buildLotWhere, isValidLotNumber } from "./lot-query";
import { computeYearBand, validateVinParam } from "./v1-validators";
import { decodeVinWithCache } from "./vin-decoder";
import { enqueue, parseRefreshLotNumbers } from "./jobs";
import { estimateCopartCost } from "../../shared/copart-fees.mjs";
import { analyzeLotWithAi } from "./ai-analyzer";
import { findMcpTool } from "./mcp-schema";

function quantile(sorted: number[], p: number): number | null {
  if (!sorted.length) return null;
  return Math.round(sorted[Math.floor((sorted.length - 1) * p)] * 100) / 100;
}

function avg(nums: number[]): number | null {
  if (!nums.length) return null;
  return Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 100) / 100;
}

export class McpExecutionError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

export async function executeMcpTool(
  name: string,
  args: Record<string, unknown>,
  principal: ApiPrincipal
): Promise<unknown> {
  const def = findMcpTool(name);
  if (!def) {
    throw new McpExecutionError(-32601, `Unknown MCP tool '${name}'.`);
  }
  if (!principal.scopes.includes(def.requiredScope)) {
    throw new McpExecutionError(
      -32003,
      `Tool '${name}' requires '${def.requiredScope}' scope.`
    );
  }

  switch (name) {
    case "search_lots": {
      const sp = new URLSearchParams();
      for (const k of ["q", "make", "model", "damage", "state"]) {
        if (typeof args[k] === "string" && args[k].trim()) sp.set(k, args[k].trim());
      }
      if (typeof args.yearMin === "number") sp.set("yearMin", String(args.yearMin));
      if (typeof args.yearMax === "number") sp.set("yearMax", String(args.yearMax));
      if (typeof args.maxBid === "number") sp.set("bidMax", String(args.maxBid));
      if (args.runsAndDrives === true) sp.set("runs", "1");
      if (args.hasKeys === true) sp.set("hasKeys", "1");
      const limit = Math.min(50, Math.max(1, Number(args.limit ?? 10) || 10));
      const { orderBy } = buildLotOrderBy(
        typeof args.sort === "string" ? args.sort : "scrapedAt",
        typeof args.dir === "string" ? args.dir : "desc"
      );
      const where = buildLotWhere(sp);
      const [total, rows] = await Promise.all([
        prisma.lot.count({ where }),
        prisma.lot.findMany({
          where,
          orderBy: [...(orderBy as unknown[]), { lotNumber: "asc" }] as never,
          take: limit,
          select: LOT_SUMMARY_SELECT,
        }),
      ]);
      return {
        total,
        returned: rows.length,
        lots: rows.map((r) => serializeLotSummary(r as unknown as Record<string, unknown>)),
      };
    }

    case "get_lot": {
      const lotNumber = String(args.lotNumber ?? "").trim();
      if (!isValidLotNumber(lotNumber)) {
        throw new McpExecutionError(-32602, "lotNumber must be 6-12 digits.");
      }
      const lot = await prisma.lot.findUnique({
        where: { lotNumber },
        include: { sale: true },
      });
      if (!lot) throw new McpExecutionError(-32004, `Lot ${lotNumber} not found.`);
      const recentBids = await prisma.bid.findMany({
        where: { lotNumber },
        orderBy: { ts: "desc" },
        take: 20,
      });
      const { sale, ...lotRest } = lot;
      return serializeLotDetail(lotRest as unknown as Record<string, unknown>, {
        sale: sale ? (sale as unknown as Record<string, unknown>) : null,
        recentBids,
      });
    }

    case "estimate_lot_cost": {
      let bid = typeof args.bid === "number" ? args.bid : undefined;
      let retailValue: number | null = null;
      let titleType: string | null = null;
      let lotRef: Record<string, unknown> | null = null;

      if (typeof args.lotNumber === "string" && args.lotNumber.trim()) {
        const lotNumber = args.lotNumber.trim();
        if (!isValidLotNumber(lotNumber)) {
          throw new McpExecutionError(-32602, "lotNumber must be 6-12 digits.");
        }
        const lot = await prisma.lot.findUnique({ where: { lotNumber } });
        if (!lot) throw new McpExecutionError(-32004, `Lot ${lotNumber} not found.`);
        if (bid === undefined) bid = lot.currentBid ?? 0;
        retailValue = lot.retailValue;
        titleType = lot.titleType;
        lotRef = {
          lotNumber: lot.lotNumber,
          year: lot.year,
          make: lot.make,
          model: lot.model,
          currentBid: lot.currentBid,
          retailValue: lot.retailValue,
          titleType: lot.titleType,
        };
      }

      if (bid === undefined || !Number.isFinite(bid) || bid < 0) {
        throw new McpExecutionError(-32602, "Provide either a valid lotNumber or a non-negative bid.");
      }

      const estimate = estimateCopartCost({
        bid,
        retailValue,
        titleType,
        shipping: typeof args.shipping === "number" ? args.shipping : 0,
        targetMarginPct:
          typeof args.targetMarginPct === "number" ? args.targetMarginPct : undefined,
      });
      return { lot: lotRef, estimate };
    }

    case "find_deals": {
      const sp = new URLSearchParams();
      if (typeof args.make === "string" && args.make.trim()) sp.set("make", args.make.trim());
      if (typeof args.state === "string" && args.state.trim()) sp.set("state", args.state.trim());
      const minDiscountPct = Math.max(0, Math.min(95, Number(args.minDiscountPct ?? 25) || 25));
      const minRetail = Math.max(1000, Number(args.minRetail ?? 5000) || 5000);
      const maxBid = Number(args.maxBid ?? 0);
      const limit = Math.min(25, Math.max(1, Number(args.limit ?? 10) || 10));

      const baseWhere = buildLotWhere(sp) as Record<string, unknown>;
      const candidates = await prisma.lot.findMany({
        where: {
          ...baseWhere,
          retailValue: { gte: minRetail },
          currentBid: { gt: 0, ...(Number.isFinite(maxBid) && maxBid > 0 ? { lte: maxBid } : {}) },
          soldPrice: null,
        } as never,
        orderBy: [{ retailValue: { sort: "desc", nulls: "last" } }],
        take: 400,
        select: LOT_SUMMARY_SELECT,
      });

      const deals = candidates
        .map((row) => {
          const est = estimateCopartCost({
            bid: row.currentBid ?? 0,
            retailValue: row.retailValue,
            titleType: row.titleType,
          });
          const discountPct = est.discountPct ?? 0;
          const runsBonus = /runs and drives/i.test(row.condition ?? "") ? 12 : 0;
          const keysBonus = /^yes$/i.test(row.keysPresent ?? "") ? 5 : 0;
          const score = Math.max(0, Math.min(100, Math.round(discountPct * 0.9 + runsBonus + keysBonus)));
          return {
            ...serializeLotSummary(row as unknown as Record<string, unknown>),
            deal: {
              score,
              discountPct,
              estimatedEquity: est.estimatedEquity,
              totalOutTheDoor: est.totalOutTheDoor,
              recommendedMaxBid: est.recommendedMaxBid,
            },
          };
        })
        .filter((d) => d.deal.discountPct >= minDiscountPct)
        .sort((a, b) => b.deal.score - a.deal.score)
        .slice(0, limit);

      return { count: deals.length, deals };
    }

    case "market_comps": {
      const make = String(args.make ?? "").trim();
      const model = String(args.model ?? "").trim();
      if (!make || !model) {
        throw new McpExecutionError(-32602, "Both make and model are required.");
      }
      const year = args.year !== undefined ? String(args.year) : null;
      const yearDelta = Math.min(10, Math.max(0, Number(args.yearDelta ?? 2) || 2));
      const yearBand = computeYearBand(year, yearDelta);
      const damage = typeof args.damage === "string" ? args.damage.trim() : "";
      const limit = Math.min(25, Math.max(1, Number(args.limit ?? 10) || 10));

      const rows = await prisma.lot.findMany({
        where: {
          make: { equals: make, mode: "insensitive" },
          model: { equals: model, mode: "insensitive" },
          ...(yearBand ? { year: yearBand } : {}),
          ...(damage ? { damage: { equals: damage, mode: "insensitive" } } : {}),
        } as never,
        orderBy: [{ scrapedAt: { sort: "desc", nulls: "last" } }],
        take: 400,
        select: { ...LOT_SUMMARY_SELECT, soldPrice: true, soldAt: true },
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
        query: { make, model, year, yearBand, damage: damage || null },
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
        comps: rows.slice(0, limit).map((r) => ({
          ...serializeLotSummary(r as unknown as Record<string, unknown>),
          soldPrice: r.soldPrice,
          soldAt: r.soldAt,
        })),
      };
    }

    case "decode_vin": {
      const vinCheck = validateVinParam(String(args.vin ?? ""));
      if (!vinCheck.ok) {
        throw new McpExecutionError(-32602, vinCheck.message);
      }
      const vin = vinCheck.vin;
      const [decoded, matchingLots] = await Promise.all([
        decodeVinWithCache(vin),
        prisma.lot.findMany({
          where: { vin: { equals: vin, mode: "insensitive" } },
          select: LOT_SUMMARY_SELECT,
          take: 10,
        }),
      ]);
      return {
        ...decoded,
        matchingLots: matchingLots.map((r) =>
          serializeLotSummary(r as unknown as Record<string, unknown>)
        ),
      };
    }

    case "list_yards": {
      const stateFilter = typeof args.state === "string" ? args.state.trim().toUpperCase() : "";
      const q = typeof args.q === "string" ? args.q.trim().toLowerCase() : "";
      const limit = Math.min(100, Math.max(1, Number(args.limit ?? 25) || 25));
      const groups = await prisma.lot.groupBy({
        by: ["yard", "yardName", "yardState"],
        where: {
          yard: { not: null },
          ...(stateFilter ? { yardState: { equals: stateFilter, mode: "insensitive" } } : {}),
        },
        _count: { _all: true },
        _avg: { currentBid: true },
      });
      let yards = groups
        .filter((g) => g.yard)
        .map((g) => ({
          yard: g.yard as string,
          yardName: g.yardName,
          yardState: g.yardState,
          lotCount: g._count._all,
          avgCurrentBid:
            g._avg.currentBid !== null ? Math.round(g._avg.currentBid * 100) / 100 : null,
        }))
        .sort((a, b) => b.lotCount - a.lotCount);
      if (q) {
        yards = yards.filter(
          (y) =>
            y.yard.toLowerCase().includes(q) ||
            (y.yardName ?? "").toLowerCase().includes(q)
        );
      }
      return { total: yards.length, yards: yards.slice(0, limit) };
    }

    case "list_sales": {
      const state = typeof args.state === "string" ? args.state.trim().toUpperCase() : "";
      const limit = Math.min(50, Math.max(1, Number(args.limit ?? 20) || 20));
      const sales = await prisma.sale.findMany({
        where: state ? { state: { equals: state, mode: "insensitive" } } : undefined,
        orderBy: [{ saleDate: "asc" }],
        take: limit,
        include: { _count: { select: { lots: true } } },
      });
      return {
        count: sales.length,
        sales: sales.map(({ _count, ...s }) => ({ ...s, lotCount: _count.lots })),
      };
    }

    case "refresh_lot": {
      const rawLots = Array.isArray(args.lotNumbers) ? args.lotNumbers : [];
      const parsed = parseRefreshLotNumbers(rawLots);
      if (!parsed.ok) {
        throw new McpExecutionError(-32602, parsed.error);
      }
      const run = await enqueue("refresh", {
        trigger: "api",
        startedBy: principal.userId,
        config: { lotNumbers: parsed.lotNumbers },
      });
      return {
        runId: run.id,
        status: run.status,
        lotNumbers: parsed.lotNumbers,
        message: "Live refresh queued on Copart worker.",
      };
    }

    case "analyze_lot": {
      const lotNumber = String(args.lotNumber ?? "").trim();
      if (!isValidLotNumber(lotNumber)) {
        throw new McpExecutionError(-32602, "lotNumber must be 6-12 digits.");
      }
      const lot = await prisma.lot.findUnique({ where: { lotNumber } });
      if (!lot) throw new McpExecutionError(-32004, `Lot ${lotNumber} not found.`);
      return analyzeLotWithAi(
        {
          lotNumber: lot.lotNumber,
          year: lot.year,
          make: lot.make,
          model: lot.model,
          trim: lot.trim,
          damage: lot.damage,
          secondaryDamage: lot.secondaryDamage,
          condition: lot.condition,
          titleType: lot.titleType,
          odometerMiles: lot.odometerMiles,
          keysPresent: lot.keysPresent,
          currentBid: lot.currentBid,
          buyNow: lot.buyNow,
          retailValue: lot.retailValue,
          images: Array.isArray(lot.images)
            ? lot.images.filter((u): u is string => typeof u === "string")
            : [],
          extra:
            lot.extra && typeof lot.extra === "object" && !Array.isArray(lot.extra)
              ? (lot.extra as Record<string, unknown>)
              : null,
        },
        {
          bid: typeof args.bid === "number" ? args.bid : undefined,
          shipping: typeof args.shipping === "number" ? args.shipping : undefined,
          targetMarginPct:
            typeof args.targetMarginPct === "number" ? args.targetMarginPct : undefined,
        }
      );
    }

    default:
      throw new McpExecutionError(-32601, `Unknown MCP tool '${name}'.`);
  }
}
