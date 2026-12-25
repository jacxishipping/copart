import { prisma } from "@/lib/db";
import { audit } from "@/lib/auth";
import { indexLotsMeilisearch } from "@/lib/search-engine";
import {
  normalizeExternalLot,
  type AuctionSource,
} from "@/lib/auction-normalizer";
import { ApiV1Error, corsPreflight, withApiV1 } from "@/lib/api-v1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return corsPreflight();
}

const MAX_INGEST_BATCH = 500;

/**
 * POST /api/v1/ingest/lots
 * Multi-auction normalized lot ingestion (supports `source: "copart" | "iaai"`).
 * Normalizes provider-specific payloads into the unified Lot schema, upserts to
 * Postgres, and syncs directly into Meilisearch.
 */
export function POST(req: Request) {
  return withApiV1(req, { scope: "write" }, async ({ principal }) => {
    const p = principal!;
    const body = (await req.json().catch(() => null)) as {
      source?: string;
      lots?: unknown;
    } | null;

    const srcRaw = String(body?.source ?? "copart").trim().toLowerCase();
    if (srcRaw !== "copart" && srcRaw !== "iaai") {
      throw new ApiV1Error(
        400,
        "INVALID_SOURCE",
        "source must be 'copart' or 'iaai'."
      );
    }
    const source: AuctionSource = srcRaw;

    if (!Array.isArray(body?.lots) || body.lots.length === 0) {
      throw new ApiV1Error(400, "VALIDATION_ERROR", "lots must be a non-empty array.");
    }
    if (body.lots.length > MAX_INGEST_BATCH) {
      throw new ApiV1Error(
        400,
        "BATCH_TOO_LARGE",
        `Maximum ${MAX_INGEST_BATCH} lots per ingest request.`
      );
    }

    const normalized = [];
    let rejected = 0;
    for (const item of body.lots) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        rejected++;
        continue;
      }
      const n = normalizeExternalLot(source, item as Record<string, unknown>);
      if (!n) {
        rejected++;
        continue;
      }
      normalized.push(n);
    }

    const now = new Date();
    const upsertedLots: string[] = [];
    for (const lot of normalized) {
      await prisma.lot.upsert({
        where: { lotNumber: lot.lotNumber },
        create: {
          lotNumber: lot.lotNumber,
          source: lot.source,
          saleId: null, // avoid FK errors for external feed sale IDs
          auctionDate: lot.auctionDate,
          yard: lot.yard,
          yardName: lot.yardName,
          yardState: lot.yardState,
          titleType: lot.titleType,
          titleState: lot.titleState,
          damage: lot.damage,
          secondaryDamage: lot.secondaryDamage,
          condition: lot.condition,
          odometer: lot.odometer,
          odometerMiles: lot.odometerMiles,
          year: lot.year,
          make: lot.make,
          model: lot.model,
          trim: lot.trim,
          bodyStyle: lot.bodyStyle,
          engine: lot.engine,
          drive: lot.drive,
          transmission: lot.transmission,
          fuel: lot.fuel,
          color: lot.color,
          keysPresent: lot.keysPresent,
          currentBid: lot.currentBid,
          buyNow: lot.buyNow,
          retailValue: lot.retailValue,
          soldPrice: lot.soldPrice,
          soldAt: lot.soldPrice ? now : null,
          saleStatus: lot.saleStatus,
          imageCount: lot.imageCount,
          images: lot.images as never,
          vin: lot.vin,
          lotUrl: lot.lotUrl,
          lotDescription: lot.lotDescription,
          extra: lot.extra as never,
          scrapedAt: now,
        },
        update: {
          source: lot.source,
          auctionDate: lot.auctionDate ?? undefined,
          yard: lot.yard ?? undefined,
          yardName: lot.yardName ?? undefined,
          yardState: lot.yardState ?? undefined,
          titleType: lot.titleType ?? undefined,
          damage: lot.damage ?? undefined,
          condition: lot.condition ?? undefined,
          odometer: lot.odometer ?? undefined,
          odometerMiles: lot.odometerMiles ?? undefined,
          year: lot.year ?? undefined,
          make: lot.make ?? undefined,
          model: lot.model ?? undefined,
          currentBid: lot.currentBid ?? undefined,
          buyNow: lot.buyNow ?? undefined,
          retailValue: lot.retailValue ?? undefined,
          soldPrice: lot.soldPrice ?? undefined,
          soldAt: lot.soldPrice ? now : undefined,
          saleStatus: lot.saleStatus ?? undefined,
          imageCount: lot.imageCount || undefined,
          images: lot.images.length ? (lot.images as never) : undefined,
          vin: lot.vin ?? undefined,
          extra: lot.extra as never,
          scrapedAt: now,
        },
      });
      upsertedLots.push(lot.lotNumber);
    }

    if (normalized.length > 0) {
      void indexLotsMeilisearch(
        normalized.map((l) => ({
          lotNumber: l.lotNumber,
          source: l.source,
          year: l.year,
          make: l.make,
          model: l.model,
          trim: l.trim,
          bodyStyle: l.bodyStyle,
          lotDescription: l.lotDescription,
          damage: l.damage,
          condition: l.condition,
          keysPresent: l.keysPresent,
          color: l.color,
          titleType: l.titleType,
          yard: l.yard,
          yardName: l.yardName,
          yardState: l.yardState,
          vin: l.vin,
          currentBid: l.currentBid,
          buyNow: l.buyNow,
          retailValue: l.retailValue,
          odometerMiles: l.odometerMiles,
          detailEnriched: false,
          scrapedAtMs: now.getTime(),
        }))
      );
    }

    await audit(
      { userId: p.userId, email: p.email, role: p.role, sessionId: p.apiKeyId ?? "session" },
      "api.ingest.lots",
      source,
      { accepted: upsertedLots.length, rejected }
    );

    return {
      status: 202,
      data: {
        source,
        accepted: upsertedLots.length,
        rejected,
        lotNumbers: upsertedLots.slice(0, 50),
      },
    };
  });
}
