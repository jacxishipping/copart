/**
 * Multi-auction normalization layer (Copart + IAAI -> unified Lot schema).
 * Pure TypeScript so Node 26 unit tests can validate normalization directly.
 */

export type AuctionSource = "copart" | "iaai";

export type NormalizedLot = {
  lotNumber: string;
  source: AuctionSource;
  saleId: string | null;
  auctionDate: string | null;
  yard: string | null;
  yardName: string | null;
  yardState: string | null;
  titleType: string | null;
  titleState: string | null;
  damage: string | null;
  secondaryDamage: string | null;
  condition: string | null;
  odometer: string | null;
  odometerMiles: number | null;
  year: string | null;
  make: string | null;
  model: string | null;
  trim: string | null;
  bodyStyle: string | null;
  engine: string | null;
  drive: string | null;
  transmission: string | null;
  fuel: string | null;
  color: string | null;
  keysPresent: string | null;
  currentBid: number | null;
  buyNow: number | null;
  retailValue: number | null;
  soldPrice: number | null;
  saleStatus: string | null;
  imageCount: number;
  images: string[];
  vin: string | null;
  lotUrl: string | null;
  lotDescription: string | null;
  extra: Record<string, unknown>;
};

function strOrNull(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s ? s : null;
}

function numOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const cleaned = typeof v === "string" ? v.replace(/[$,\s]/g, "") : v;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function parseMiles(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) return Math.max(0, Math.trunc(raw));
  if (typeof raw !== "string") return null;
  const m = raw.replace(/,/g, "").match(/\d+/);
  return m ? parseInt(m[0], 10) : null;
}

function normalizeImages(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((x) => {
      if (typeof x === "string") return x.trim();
      if (x && typeof x === "object") {
        const o = x as Record<string, unknown>;
        return String(o.fullUrl ?? o.highResUrl ?? o.url ?? "").trim();
      }
      return "";
    })
    .filter((u) => /^https?:\/\//i.test(u));
}

export function normalizeExternalLot(
  source: AuctionSource,
  raw: Record<string, unknown>
): NormalizedLot | null {
  if (source === "iaai") {
    const stock = strOrNull(raw.stockNumber ?? raw.salvageId ?? raw.lotNumber ?? raw.id);
    if (!stock || !/^[A-Za-z0-9_-]{4,24}$/.test(stock)) return null;
    const lotNumber = stock.startsWith("iaai-") ? stock : `iaai-${stock}`;
    const images = normalizeImages(raw.images ?? raw.photos);
    const odoStr = strOrNull(raw.odometer ?? raw.mileage);
    const odoMiles = parseMiles(raw.odometerMiles ?? raw.mileage ?? raw.odometer);
    const runDrive = raw.runAndDrive === true ? "Run and Drive" : strOrNull(raw.condition ?? raw.engineStatus);
    const keys =
      raw.hasKeys === true
        ? "YES"
        : raw.hasKeys === false
          ? "NO"
          : strOrNull(raw.keyStatus ?? raw.keysPresent);

    return {
      lotNumber,
      source: "iaai",
      saleId: strOrNull(raw.auctionId ?? raw.saleId),
      auctionDate: strOrNull(raw.auctionDate ?? raw.saleDate),
      yard: strOrNull(raw.branchCode ?? raw.branchId ?? raw.yard),
      yardName: strOrNull(raw.branchName ?? raw.yardName),
      yardState: strOrNull(raw.branchState ?? raw.state ?? raw.yardState)?.toUpperCase() ?? null,
      titleType: strOrNull(raw.titleSaleDoc ?? raw.titleType),
      titleState: strOrNull(raw.titleState)?.toUpperCase() ?? null,
      damage: strOrNull(raw.primaryDamage ?? raw.damage),
      secondaryDamage: strOrNull(raw.secondaryDamage),
      condition: runDrive,
      odometer: odoStr ?? (odoMiles !== null ? `${odoMiles.toLocaleString()} mi` : null),
      odometerMiles: odoMiles,
      year: strOrNull(raw.year),
      make: strOrNull(raw.make)?.toUpperCase() ?? null,
      model: strOrNull(raw.model)?.toUpperCase() ?? null,
      trim: strOrNull(raw.trim ?? raw.series),
      bodyStyle: strOrNull(raw.bodyStyle),
      engine: strOrNull(raw.engine),
      drive: strOrNull(raw.driveLine ?? raw.drive),
      transmission: strOrNull(raw.transmission),
      fuel: strOrNull(raw.fuelType ?? raw.fuel),
      color: strOrNull(raw.exteriorColor ?? raw.color),
      keysPresent: keys,
      currentBid: numOrNull(raw.currentBid ?? raw.highBid),
      buyNow: numOrNull(raw.buyNowPrice ?? raw.buyNow),
      retailValue: numOrNull(raw.acv ?? raw.actualCashValue ?? raw.retailValue),
      soldPrice: numOrNull(raw.soldPrice ?? raw.finalBid),
      saleStatus: strOrNull(raw.saleStatus ?? raw.status),
      imageCount: images.length,
      images,
      vin: strOrNull(raw.vin)?.toUpperCase() ?? null,
      lotUrl:
        strOrNull(raw.lotUrl ?? raw.url) ??
        `https://www.iaai.com/VehicleDetail/${encodeURIComponent(stock)}`,
      lotDescription: strOrNull(raw.lotDescription ?? raw.description),
      extra: {
        provider: "iaai",
        rawStockNumber: stock,
        ...(raw.extra && typeof raw.extra === "object" ? (raw.extra as Record<string, unknown>) : {}),
      },
    };
  }

  // Copart canonical payload normalization
  const lotNumber = strOrNull(raw.lotNumber ?? raw.lot_number ?? raw.ln);
  if (!lotNumber || !/^\d{5,12}$/.test(lotNumber)) return null;
  const images = normalizeImages(raw.images);
  const odoMiles = parseMiles(raw.odometerMiles ?? raw.odometer);
  return {
    lotNumber,
    source: "copart",
    saleId: strOrNull(raw.saleId ?? raw.sale_id),
    auctionDate: strOrNull(raw.auctionDate ?? raw.auction_date),
    yard: strOrNull(raw.yard),
    yardName: strOrNull(raw.yardName ?? raw.yard_name),
    yardState: strOrNull(raw.yardState ?? raw.yard_state)?.toUpperCase() ?? null,
    titleType: strOrNull(raw.titleType ?? raw.title_type),
    titleState: strOrNull(raw.titleState ?? raw.title_state)?.toUpperCase() ?? null,
    damage: strOrNull(raw.damage),
    secondaryDamage: strOrNull(raw.secondaryDamage ?? raw.secondary_damage),
    condition: strOrNull(raw.condition),
    odometer: strOrNull(raw.odometer),
    odometerMiles: odoMiles,
    year: strOrNull(raw.year),
    make: strOrNull(raw.make)?.toUpperCase() ?? null,
    model: strOrNull(raw.model)?.toUpperCase() ?? null,
    trim: strOrNull(raw.trim),
    bodyStyle: strOrNull(raw.bodyStyle ?? raw.body_style),
    engine: strOrNull(raw.engine),
    drive: strOrNull(raw.drive),
    transmission: strOrNull(raw.transmission),
    fuel: strOrNull(raw.fuel),
    color: strOrNull(raw.color),
    keysPresent: strOrNull(raw.keysPresent ?? raw.keys_present),
    currentBid: numOrNull(raw.currentBid ?? raw.current_bid),
    buyNow: numOrNull(raw.buyNow ?? raw.buy_now),
    retailValue: numOrNull(raw.retailValue ?? raw.retail_value),
    soldPrice: numOrNull(raw.soldPrice ?? raw.sold_price),
    saleStatus: strOrNull(raw.saleStatus ?? raw.sale_status),
    imageCount: images.length,
    images,
    vin: strOrNull(raw.vin)?.toUpperCase() ?? null,
    lotUrl: strOrNull(raw.lotUrl ?? raw.lot_url) ?? `https://www.copart.com/lot/${lotNumber}`,
    lotDescription: strOrNull(raw.lotDescription ?? raw.lot_description),
    extra:
      raw.extra && typeof raw.extra === "object" && !Array.isArray(raw.extra)
        ? (raw.extra as Record<string, unknown>)
        : {},
  };
}
