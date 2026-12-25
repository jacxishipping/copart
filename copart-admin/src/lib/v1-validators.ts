import { isValidLotNumber } from "../../shared/filters.mjs";

export const MAX_BATCH_LOTS = 100;

export function validateVinParam(
  raw: string
): { ok: true; vin: string; isExact: boolean } | { ok: false; message: string } {
  const cleaned = String(raw ?? "").trim().toUpperCase();
  if (!/^[A-HJ-NPR-Z0-9*]{6,17}$/.test(cleaned)) {
    return {
      ok: false,
      message: "VIN must be 6-17 characters (alphanumeric excluding I, O, Q; trailing '*' allowed).",
    };
  }
  const stripped = cleaned.replace(/\*+$/, "");
  if (stripped.length < 6 || stripped.includes("*")) {
    return {
      ok: false,
      message: "VIN prefix before '*' must be at least 6 characters with no embedded wildcards.",
    };
  }
  return {
    ok: true,
    vin: stripped,
    isExact: stripped.length === 17 && !cleaned.includes("*"),
  };
}

export function validateBatchLotNumbers(
  input: unknown
): { ok: true; lotNumbers: string[] } | { ok: false; message: string } {
  if (!Array.isArray(input) || input.length === 0) {
    return { ok: false, message: "lotNumbers must be a non-empty array." };
  }
  if (input.length > MAX_BATCH_LOTS) {
    return {
      ok: false,
      message: `Maximum ${MAX_BATCH_LOTS} lotNumbers per batch request.`,
    };
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of input) {
    const s = typeof item === "number" ? String(item) : String(item ?? "").trim();
    if (!isValidLotNumber(s)) {
      return { ok: false, message: `Invalid lot number: ${s.slice(0, 32)}` };
    }
    if (!seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return { ok: true, lotNumbers: out };
}

/** RFC 4180 CSV escaping with spreadsheet formula-injection neutralization. */
export function csvSafeCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\n\r]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function computeYearBand(
  year: string | null | undefined,
  delta = 2
): { gte: string; lte: string } | null {
  if (!year) return null;
  const n = Number(String(year).replace(/[^0-9]/g, ""));
  if (!Number.isFinite(n) || n < 1900 || n > 2100) return null;
  return {
    gte: String(Math.max(1900, Math.trunc(n) - delta)),
    lte: String(Math.min(2100, Math.trunc(n) + delta)),
  };
}
