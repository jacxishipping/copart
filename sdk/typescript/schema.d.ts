/**
 * Strongly typed DTO definitions matching the Copart OpenAPI 3.1 contract (/api/v1/openapi.json).
 * Regenerate full OpenAPI path types anytime against a running instance with:
 *   npm run generate:types (inside copart-admin)
 */

export interface ApiEnvelope<T, M = Record<string, unknown>> {
  data: T;
  meta?: M;
  requestId: string;
}

export interface ApiErrorEnvelope {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
  requestId: string;
}

export interface LotSummary {
  lotNumber: string;
  saleId: string | null;
  year: number | null;
  make: string | null;
  model: string | null;
  trim: string | null;
  bodyStyle: string | null;
  damage: string | null;
  secondaryDamage: string | null;
  condition: string | null;
  odometer: string | null;
  odometerMiles: number | null;
  engine: string | null;
  drive: string | null;
  transmission: string | null;
  fuel: string | null;
  color: string | null;
  keysPresent: string | null;
  currentBid: number | null;
  buyNow: number | null;
  retailValue: number | null;
  minBid: number | null;
  bidStatus: string | null;
  saleStatus: string | null;
  auctionDate: string | null;
  yard: string | null;
  yardName: string | null;
  yardState: string | null;
  titleType: string | null;
  titleState: string | null;
  imageCount: number | null;
  thumbnailUrl: string | null;
  images: string[];
  vin: string | null;
  lotUrl: string | null;
  detailEnriched: boolean;
  scrapedAt: string | null;
}

export interface LotDetail extends LotSummary {
  soldPrice?: number | null;
  soldAt?: string | null;
  media: {
    images: string[];
    thumbs: string[];
    hires: string[];
    types: string[];
    engineVideo: string[];
  };
  announcements: string | null;
  announcementFlags: string[];
  damageReport: {
    panels: unknown[];
    groups: Record<string, unknown>;
    crDamages: unknown[];
  };
  reserveMet: unknown;
  lotSold: unknown;
  sale?: SaleSummary | null;
  recentBids?: Array<{
    id: string;
    currentBid: number | null;
    buyNow: number | null;
    saleStatus: string | null;
    capturedAt: string;
  }>;
}

export interface SaleSummary {
  saleId: string;
  yardNumber: string | null;
  yardName: string | null;
  yardState: string | null;
  saleDate: string | null;
  saleTime: string | null;
  saleType: string | null;
  itemCount: number | null;
  lotCount?: number;
}

export interface YardSummary {
  yard: string;
  yardName: string | null;
  yardState: string | null;
  lotCount: number;
  salesCount: number;
  avgCurrentBid: number | null;
}

export interface MakeSummary {
  make: string;
  lotCount: number;
  avgCurrentBid: number | null;
}

export interface CostEstimate {
  bid: number;
  buyerFee: number;
  virtualBidFee: number;
  gateFee: number;
  environmentalFee: number;
  titleFee: number;
  totalCopartFees: number;
  shipping: number;
  repairEstimate: number;
  totalOutTheDoor: number;
  retailValue: number | null;
  estimatedEquity: number | null;
  discountPct: number | null;
  recommendedMaxBid: number | null;
}

export interface DealLot extends LotSummary {
  deal: {
    score: number;
    discountPct: number;
    estimatedEquity: number | null;
    totalOutTheDoor: number;
    totalCopartFees: number;
    recommendedMaxBid: number | null;
  };
}

export interface MarketCompsData {
  query: {
    make: string;
    model: string;
    year: string | null;
    yearBand: { gte: number; lte: number } | null;
    damage: string | null;
  };
  stats: {
    sampleSize: number;
    activeWithBids: number;
    soldCount: number;
    avgCurrentBid: number | null;
    medianCurrentBid: number | null;
    p25CurrentBid: number | null;
    p75CurrentBid: number | null;
    avgSoldPrice: number | null;
    medianSoldPrice: number | null;
    avgRetailValue: number | null;
  };
  comps: Array<LotSummary & { soldPrice: number | null; soldAt: string | null }>;
}

export interface VinDecodeData {
  vin: string;
  cached: boolean;
  year: number | null;
  make: string | null;
  model: string | null;
  trim: string | null;
  bodyClass: string | null;
  engine: string | null;
  driveType: string | null;
  fuelType: string | null;
  recallCount: number;
  recalls: unknown[];
  matchingLots?: LotSummary[];
}

export interface ArchiveImagesData {
  lotNumber: string;
  sourceCount: number;
  uploadedCount: number;
  archivedUrls: string[];
  failed: Array<{ sourceUrl: string; reason: string }>;
}

export interface HealthData {
  status: string;
  version: string;
  db: string;
  catalog: {
    lots: number;
    sales: number;
    lastScraped: string | null;
  };
  worker: {
    online: boolean;
    status: string;
    currentJobName?: string | null;
    currentRunId?: string | null;
    hostname?: string | null;
    lastSeenAt: string | null;
  };
  redis: {
    configured: boolean;
    ok: boolean;
    latencyMs?: number;
    error?: string;
  };
  searchEngine: {
    engine: "meilisearch" | "postgres-trgm";
    configured: boolean;
    ok: boolean;
    latencyMs?: number;
  };
  storage: {
    r2Configured: boolean;
  };
  time: string;
}

export interface SearchLotsQuery {
  q?: string;
  make?: string;
  model?: string;
  damage?: string;
  state?: string;
  yard?: string;
  yearMin?: number;
  yearMax?: number;
  bidMin?: number;
  bidMax?: number;
  runs?: boolean | string;
  hasKeys?: boolean | string;
  sort?: "scrapedAt" | "currentBid" | "buyNow" | "retailValue" | "year" | "odometer" | "auctionDate";
  dir?: "asc" | "desc";
  page?: number;
  perPage?: number;
  cursor?: string;
  fields?: "summary" | "full";
}

export interface StreamLotsRequest {
  q?: string;
  make?: string;
  model?: string;
  state?: string;
  damage?: string;
  yearMin?: number;
  yearMax?: number;
  bidMin?: number;
  bidMax?: number;
  runsAndDrives?: boolean;
  hasKeys?: boolean;
  limit?: number;
  fields?: "summary" | "full";
}
