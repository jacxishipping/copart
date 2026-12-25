import "server-only";
import { prisma } from "./db";

const CACHE_TTL_MS = 7 * 86_400_000;
const FETCH_TIMEOUT_MS = 8_000;

function cleanField(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s || s === "Not Applicable" || s === "null") return null;
  return s;
}

async function fetchJson(url: string): Promise<Record<string, unknown> | null> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
  try {
    const r = await fetch(url, {
      headers: { accept: "application/json", "user-agent": "copart-api/1.0" },
      signal: ctl.signal,
    });
    if (!r.ok) return null;
    return (await r.json()) as Record<string, unknown>;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function decodeVinWithCache(vinInput: string, refresh = false) {
  const vin = vinInput.trim().toUpperCase();

  if (!refresh) {
    const cached = await prisma.vinDecodeCache.findUnique({ where: { vin } });
    if (cached && Date.now() - cached.fetchedAt.getTime() < CACHE_TTL_MS) {
      return { ...cached, cached: true };
    }
  }

  const vpic = await fetchJson(
    `https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/${encodeURIComponent(vin)}?format=json`
  );
  const results = Array.isArray(vpic?.Results) ? vpic.Results : [];
  const row = (results[0] ?? {}) as Record<string, unknown>;

  const make = cleanField(row.Make);
  const model = cleanField(row.Model);
  const modelYear = cleanField(row.ModelYear);

  let recalls: unknown[] = [];
  if (make && model && modelYear) {
    const rec = await fetchJson(
      `https://api.nhtsa.gov/recalls/recallsByVehicle?make=${encodeURIComponent(
        make
      )}&model=${encodeURIComponent(model)}&modelYear=${encodeURIComponent(modelYear)}`
    );
    const list = Array.isArray(rec?.results) ? rec.results : [];
    recalls = list.slice(0, 25).map((item) => {
      const it = item as Record<string, unknown>;
      return {
        campaignNumber: cleanField(it.NHTSACampaignNumber),
        component: cleanField(it.Component),
        summary: cleanField(it.Summary),
        consequence: cleanField(it.Consequence),
        remedy: cleanField(it.Remedy),
        reportDate: cleanField(it.ReportReceivedDate),
      };
    });
  }

  const data = {
    make,
    model,
    modelYear,
    trim: cleanField(row.Trim) ?? cleanField(row.Series),
    bodyClass: cleanField(row.BodyClass),
    vehicleType: cleanField(row.VehicleType),
    engineCylinders: cleanField(row.EngineCylinders),
    displacementL: cleanField(row.DisplacementL),
    fuelType: cleanField(row.FuelTypePrimary),
    driveType: cleanField(row.DriveType),
    transmissionStyle: cleanField(row.TransmissionStyle),
    manufacturer: cleanField(row.Manufacturer),
    plantCountry: cleanField(row.PlantCountry),
    gvwr: cleanField(row.GVWR),
    recalls: recalls as never,
    raw: {
      errorCode: cleanField(row.ErrorCode),
      errorText: cleanField(row.ErrorText),
      doors: cleanField(row.Doors),
      airBagLocFront: cleanField(row.AirBagLocFront),
      abs: cleanField(row.ABS),
      esc: cleanField(row.ESC),
      engineHP: cleanField(row.EngineHP),
      electrificationLevel: cleanField(row.ElectrificationLevel),
    } as never,
    fetchedAt: new Date(),
  };

  const saved = await prisma.vinDecodeCache.upsert({
    where: { vin },
    create: { vin, ...data },
    update: data,
  });

  return { ...saved, cached: false };
}
