/**
 * Shared job allowlist & argument builder used by both the API and the worker.
 * Plain ESM so the worker container (which does not ship `src/`) imports it directly.
 */
import { isValidLotNumber } from "./filters.mjs";

export const MAX_REFRESH_LOTS = 50;
export const MAX_TARGET_YARDS = 100;
export const MAX_TARGET_STATES = 60;
export const MAX_JOB_SHARDS = 16;

/**
 * Partition an array of yard numbers into balanced round-robin shards for
 * parallel BullMQ execution across worker concurrency / multiple workers.
 * @param {string[]} items
 * @param {number} shards
 * @returns {string[][]}
 */
export function splitIntoShards(items, shards) {
  const clean = [...new Set(items.map((x) => String(x).trim()).filter(Boolean))];
  const count = Math.max(1, Math.min(MAX_JOB_SHARDS, Math.trunc(Number(shards) || 1), clean.length || 1));
  if (clean.length === 0) return [];
  /** @type {string[][]} */
  const buckets = Array.from({ length: count }, () => []);
  for (let i = 0; i < clean.length; i++) {
    buckets[i % count].push(clean[i]);
  }
  return buckets.filter((b) => b.length > 0);
}

/**
 * Validate and deduplicate numeric yard numbers for targeted crawls.
 * @param {unknown} input
 * @returns {{ ok: true, yards: string[] } | { ok: false, error: string }}
 */
export function parseYardsFilter(input) {
  if (!Array.isArray(input) || input.length === 0) {
    return { ok: false, error: "yards must be a non-empty array of numeric yard numbers." };
  }
  if (input.length > MAX_TARGET_YARDS) {
    return { ok: false, error: `Maximum ${MAX_TARGET_YARDS} yards per job.` };
  }
  /** @type {string[]} */
  const out = [];
  const seen = new Set();
  for (const item of input) {
    const s = String(item ?? "").trim();
    if (!/^\d{1,6}$/.test(s)) {
      return { ok: false, error: `Invalid yard number: ${s.slice(0, 20)}` };
    }
    if (!seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return { ok: true, yards: out };
}

/**
 * Validate and deduplicate 2-letter state/province codes for targeted crawls.
 * @param {unknown} input
 * @returns {{ ok: true, states: string[] } | { ok: false, error: string }}
 */
export function parseStatesFilter(input) {
  if (!Array.isArray(input) || input.length === 0) {
    return { ok: false, error: "states must be a non-empty array of 2-letter state codes." };
  }
  if (input.length > MAX_TARGET_STATES) {
    return { ok: false, error: `Maximum ${MAX_TARGET_STATES} states per job.` };
  }
  /** @type {string[]} */
  const out = [];
  const seen = new Set();
  for (const item of input) {
    const s = String(item ?? "").trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(s)) {
      return { ok: false, error: `Invalid 2-letter state code: ${s.slice(0, 20)}` };
    }
    if (!seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return { ok: true, states: out };
}

export const JOB_TIMEOUT_MIN = {
  catalog: 240,
  incremental: 90,
  enrich: 600,
  refresh: 15,
  sniper: 30,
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
      const a = ["-m", "copart", "full", "--once"];
      const my = Number(cfg?.maxYards);
      if (Number.isFinite(my) && my > 0) a.push("--max-yards", String(Math.min(1000, Math.trunc(my))));
      if (Array.isArray(cfg?.yards) && cfg.yards.length) {
        const y = parseYardsFilter(cfg.yards);
        if (!y.ok) return null;
        a.push("--yards", y.yards.join(","));
      }
      if (Array.isArray(cfg?.states) && cfg.states.length) {
        const st = parseStatesFilter(cfg.states);
        if (!st.ok) return null;
        a.push("--states", st.states.join(","));
      }
      if (cfg?.skipExisting === true) a.push("--skip-existing");
      else if (cfg?.skipExisting === false) a.push("--no-skip-existing");
      return a;
    }
    case "incremental": {
      const a = ["-m", "copart", "incremental", "--once"];
      const my = Number(cfg?.maxYards);
      if (Number.isFinite(my) && my > 0) a.push("--max-yards", String(Math.min(1000, Math.trunc(my))));
      if (Array.isArray(cfg?.yards) && cfg.yards.length) {
        const y = parseYardsFilter(cfg.yards);
        if (!y.ok) return null;
        a.push("--yards", y.yards.join(","));
      }
      if (Array.isArray(cfg?.states) && cfg.states.length) {
        const st = parseStatesFilter(cfg.states);
        if (!st.ok) return null;
        a.push("--states", st.states.join(","));
      }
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
    case "sniper": {
      // Sniper resolves upcoming/closing auction lots from Postgres in the worker
      // and passes them via COPART_ENRICH_LOTS_FILE to `copart enrich --max-lots`.
      const ml = Number(cfg?.maxLots ?? 150);
      const bounded = Number.isFinite(ml) && ml > 0 ? Math.min(500, Math.trunc(ml)) : 150;
      return ["-m", "copart", "enrich", "--max-lots", String(bounded)];
    }
    default:
      return null;
  }
}
