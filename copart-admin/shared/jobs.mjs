/**
 * Shared job allowlist & argument builder used by both the API and the worker.
 * Plain ESM so the worker container (which does not ship `src/`) imports it directly.
 */
import { isValidLotNumber } from "./filters.mjs";

export const MAX_REFRESH_LOTS = 50;

export const JOB_TIMEOUT_MIN = {
  catalog: 240,
  incremental: 90,
  enrich: 600,
  refresh: 15,
};

/**
 * Validate and deduplicate lot numbers for an on-demand `refresh` job.
 * @param {unknown} input
 * @returns {{ ok: true, lotNumbers: string[] } | { ok: false, error: string }}
 */
export function parseRefreshLotNumbers(input) {
  if (!Array.isArray(input) || input.length === 0) {
    return { ok: false, error: "lotNumbers must be a non-empty array of numeric lot numbers." };
  }
  if (input.length > MAX_REFRESH_LOTS) {
    return { ok: false, error: `Maximum ${MAX_REFRESH_LOTS} lotNumbers per refresh request.` };
  }
  /** @type {string[]} */
  const out = [];
  const seen = new Set();
  for (const item of input) {
    const s = typeof item === "number" ? String(item) : String(item ?? "").trim();
    if (!isValidLotNumber(s)) {
      return { ok: false, error: `Invalid lot number: ${s.slice(0, 32)}` };
    }
    if (!seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return { ok: true, lotNumbers: out };
}

/**
 * Build allowlisted Python argv for a job run. Returns null if invalid.
 * Never passes unvalidated strings to the subprocess.
 * @param {string} jobName
 * @param {Record<string, unknown>} [cfg]
 * @returns {string[] | null}
 */
export function buildJobArgv(jobName, cfg = {}) {
  switch (jobName) {
    case "catalog": {
      const a = ["-m", "copart", "full"];
      const my = Number(cfg?.maxYards);
      if (Number.isFinite(my) && my > 0) a.push("--max-yards", String(Math.min(1000, Math.trunc(my))));
      else a.push("--once");
      return a;
    }
    case "incremental": {
      const a = ["-m", "copart", "incremental", "--once"];
      const my = Number(cfg?.maxYards);
      if (Number.isFinite(my) && my > 0) a.push("--max-yards", String(Math.min(1000, Math.trunc(my))));
      return a;
    }
    case "enrich": {
      const a = ["-m", "copart", "enrich"];
      const ml = Number(cfg?.maxLots);
      if (Number.isFinite(ml) && ml > 0) a.push("--max-lots", String(Math.min(500_000, Math.trunc(ml))));
      else a.push("--loop");
      return a;
    }
    case "refresh": {
      const parsed = parseRefreshLotNumbers(cfg?.lotNumbers);
      if (!parsed.ok) return null;
      return ["-m", "copart", "lot", ...parsed.lotNumbers];
    }
    default:
      return null;
  }
}
