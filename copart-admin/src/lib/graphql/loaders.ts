import "server-only";
import DataLoader from "dataloader";
import { prisma } from "@/lib/db";

export type GraphQLLoaders = ReturnType<typeof createLoaders>;

/**
 * Per-request DataLoaders batch nested GraphQL lookups into single SQL queries,
 * preventing N+1 storms when querying `lots { sale bids prices }`.
 */
export function createLoaders() {
  const saleById = new DataLoader<string, Record<string, unknown> | null>(
    async (ids) => {
      const unique = [...new Set(ids)];
      const rows = await prisma.sale.findMany({
        where: { id: { in: unique } },
        include: { _count: { select: { lots: true } } },
      });
      const map = new Map<string, Record<string, unknown>>();
      for (const r of rows) {
        const { _count, ...rest } = r;
        map.set(r.id, { ...rest, lotCount: _count.lots });
      }
      return ids.map((id) => map.get(id) ?? null);
    }
  );

  const bidsByLot = new DataLoader<string, Array<Record<string, unknown>>>(
    async (lotNumbers) => {
      const unique = [...new Set(lotNumbers)];
      const rows = await prisma.bid.findMany({
        where: { lotNumber: { in: unique } },
        orderBy: { ts: "desc" },
        take: unique.length * 50,
      });
      const grouped = new Map<string, Array<Record<string, unknown>>>();
      for (const r of rows) {
        const arr = grouped.get(r.lotNumber) ?? [];
        arr.push(r as unknown as Record<string, unknown>);
        grouped.set(r.lotNumber, arr);
      }
      return lotNumbers.map((ln) => grouped.get(ln) ?? []);
    }
  );

  const pricesByLot = new DataLoader<string, Array<Record<string, unknown>>>(
    async (lotNumbers) => {
      const unique = [...new Set(lotNumbers)];
      const rows = await prisma.lotPrice.findMany({
        where: { lotNumber: { in: unique } },
        orderBy: { observedAt: "asc" },
        take: unique.length * 100,
      });
      const grouped = new Map<string, Array<Record<string, unknown>>>();
      for (const r of rows) {
        const arr = grouped.get(r.lotNumber) ?? [];
        arr.push(r as unknown as Record<string, unknown>);
        grouped.set(r.lotNumber, arr);
      }
      return lotNumbers.map((ln) => grouped.get(ln) ?? []);
    }
  );

  const deliveriesByWebhook = new DataLoader<string, Array<Record<string, unknown>>>(
    async (webhookIds) => {
      const unique = [...new Set(webhookIds)];
      const rows = await prisma.webhookDelivery.findMany({
        where: { webhookId: { in: unique } },
        orderBy: { createdAt: "desc" },
        take: unique.length * 30,
      });
      const grouped = new Map<string, Array<Record<string, unknown>>>();
      for (const r of rows) {
        const arr = grouped.get(r.webhookId) ?? [];
        arr.push(r as unknown as Record<string, unknown>);
        grouped.set(r.webhookId, arr);
      }
      return webhookIds.map((id) => grouped.get(id) ?? []);
    }
  );

  return { saleById, bidsByLot, pricesByLot, deliveriesByWebhook };
}
