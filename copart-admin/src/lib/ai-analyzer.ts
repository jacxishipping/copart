/**
 * Pure deterministic vehicle damage, risk-flag, repair-cost, and Buy/Pass
 * underwriting engine — plus optional Gemini Vision multimodal enhancement
 * when GEMINI_API_KEY is configured (zero extra SDK dependencies).
 *
 * Pure TypeScript (no "server-only" / DB imports) so Node 26 tests verify it directly.
 */
import { estimateCopartCost } from "../../shared/copart-fees.mjs";

export type LotForAnalysis = {
  lotNumber: string;
  year?: string | number | null;
  make?: string | null;
  model?: string | null;
  trim?: string | null;
  damage?: string | null;
  secondaryDamage?: string | null;
  condition?: string | null;
  titleType?: string | null;
  odometerMiles?: number | null;
  keysPresent?: string | null;
  currentBid?: number | null;
  buyNow?: number | null;
  retailValue?: number | null;
  images?: string[];
  extra?: Record<string, unknown> | null;
};

export type RepairEstimate = {
  low: number;
  mid: number;
  high: number;
  basis: string;
};

export type LotAnalysisResult = {
  lotNumber: string;
  mode: "heuristic" | "gemini-vision";
  verdict: "BUY" | "CONSIDER" | "PASS";
  confidence: number;
  score: number;
  repairEstimate: RepairEstimate;
  costSummary: {
    targetBid: number;
    copartFees: number;
    shipping: number;
    allInWithMidRepair: number;
    retailValue: number | null;
    projectedProfitMid: number | null;
    projectedMarginPct: number | null;
    maxSafeBid: number | null;
  };
  riskFlags: Array<{ severity: "high" | "medium" | "low"; code: string; message: string }>;
  positives: string[];
  visionFindings?: {
    airbagsDeployed?: string;
    structuralRisk?: string;
    floodIndicators?: string;
    summary?: string;
    imagesAnalyzed: number;
  };
};

type DamageProfile = {
  pctLow: number;
  pctMid: number;
  pctHigh: number;
  minUsd: number;
  severity: "high" | "medium" | "low";
  label: string;
};

const DAMAGE_PROFILES: Array<[RegExp, DamageProfile]> = [
  [/burn|fire/i, { pctLow: 0.45, pctMid: 0.65, pctHigh: 0.9, minUsd: 5500, severity: "high", label: "Fire / burn damage" }],
  [/water|flood|biohazard/i, { pctLow: 0.35, pctMid: 0.55, pctHigh: 0.8, minUsd: 4000, severity: "high", label: "Flood / water / biohazard risk" }],
  [/rollover|frame|undercarriage|all over/i, { pctLow: 0.32, pctMid: 0.48, pctHigh: 0.7, minUsd: 4500, severity: "high", label: "Structural / rollover / all-over damage" }],
  [/mechanical|transmission|engine/i, { pctLow: 0.18, pctMid: 0.3, pctHigh: 0.45, minUsd: 2500, severity: "medium", label: "Mechanical / powertrain repair" }],
  [/front end/i, { pctLow: 0.16, pctMid: 0.26, pctHigh: 0.4, minUsd: 2200, severity: "medium", label: "Front-end collision (check radiator/frame/airbags)" }],
  [/rear end|side|top\/roof/i, { pctLow: 0.12, pctMid: 0.21, pctHigh: 0.34, minUsd: 1600, severity: "medium", label: "Body panel / rear or side impact" }],
  [/hail|vandalism|minor dent|scratch|normal wear/i, { pctLow: 0.05, pctMid: 0.1, pctHigh: 0.18, minUsd: 700, severity: "low", label: "Cosmetic / hail / minor wear" }],
];

export function analyzeLotHeuristic(
  lot: LotForAnalysis,
  opts: { bid?: number; shipping?: number; targetMarginPct?: number } = {}
): LotAnalysisResult {
  const retail = typeof lot.retailValue === "number" && lot.retailValue > 0 ? lot.retailValue : null;
  const baseValue = retail ?? 16_000;
  const bid =
    typeof opts.bid === "number" && opts.bid >= 0
      ? opts.bid
      : typeof lot.currentBid === "number" && lot.currentBid > 0
        ? lot.currentBid
        : 0;
  const shipping = Math.max(0, Number(opts.shipping ?? 0) || 0);
  const targetMarginPct = Math.max(5, Math.min(60, Number(opts.targetMarginPct ?? 25) || 25));

  const dmgText = `${lot.damage ?? ""} ${lot.secondaryDamage ?? ""}`.trim();
  const matched =
    DAMAGE_PROFILES.find(([re]) => re.test(dmgText))?.[1] ?? {
      pctLow: 0.14,
      pctMid: 0.24,
      pctHigh: 0.38,
      minUsd: 1800,
      severity: "medium" as const,
      label: lot.damage ? `Reported damage: ${lot.damage}` : "Unclassified auction damage",
    };

  const extra = lot.extra && typeof lot.extra === "object" ? lot.extra : {};
  const panels = Array.isArray(extra.damage_details) ? extra.damage_details.length : 0;
  const panelBump = panels > 4 ? 1 + Math.min(0.25, (panels - 4) * 0.03) : 1;

  const low = Math.round(Math.max(matched.minUsd * 0.75, baseValue * matched.pctLow) * panelBump);
  const mid = Math.round(Math.max(matched.minUsd, baseValue * matched.pctMid) * panelBump);
  const high = Math.round(Math.max(matched.minUsd * 1.4, baseValue * matched.pctHigh) * panelBump);

  const riskFlags: LotAnalysisResult["riskFlags"] = [];
  const positives: string[] = [];

  if (matched.severity === "high") {
    riskFlags.push({ severity: "high", code: "SEVERE_DAMAGE", message: matched.label });
  } else if (matched.severity === "medium") {
    riskFlags.push({ severity: "medium", code: "MODERATE_DAMAGE", message: matched.label });
  } else {
    positives.push(matched.label);
  }

  const cond = String(lot.condition ?? "");
  if (/runs and drives/i.test(cond)) {
    positives.push("Verified Run and Drive at check-in");
  } else if (/engine start/i.test(cond)) {
    positives.push("Engine Start Program verified (drivability unverified)");
  } else if (/stationary|enhanced/i.test(cond) || !cond) {
    riskFlags.push({
      severity: "medium",
      code: "NO_RUN_VERIFY",
      message: cond ? `Condition: ${cond}` : "Not verified as Run & Drive",
    });
  }

  if (/^yes$/i.test(String(lot.keysPresent ?? ""))) {
    positives.push("Keys present");
  } else {
    riskFlags.push({
      severity: "low",
      code: "NO_KEYS",
      message: "Keys missing or unconfirmed (+$250–$600 locksmith/fob cost)",
    });
  }

  const title = String(lot.titleType ?? "");
  if (/clean|clear/i.test(title)) {
    positives.push(`Clean title (${title})`);
  } else if (/non-repairable|parts only|junk|certificate of destruction|bill of sale/i.test(title)) {
    riskFlags.push({
      severity: "high",
      code: "NON_REPAIRABLE_TITLE",
      message: `Restricted / non-rebuildable title: ${title}`,
    });
  } else if (/salvage|rebuilt/i.test(title)) {
    riskFlags.push({
      severity: "low",
      code: "SALVAGE_TITLE",
      message: `Branded title (${title}) — expect 20–35% resale discount vs clean retail`,
    });
  }

  if (typeof lot.odometerMiles === "number" && lot.odometerMiles > 180_000) {
    riskFlags.push({
      severity: "medium",
      code: "HIGH_MILEAGE",
      message: `High mileage (${lot.odometerMiles.toLocaleString()} mi)`,
    });
  }

  const flags = Array.isArray(extra.announcement_flags) ? extra.announcement_flags : [];
  if (flags.length > 0) {
    riskFlags.push({
      severity: "medium",
      code: "ANNOUNCEMENTS",
      message: `Seller announcements: ${flags.slice(0, 3).join(", ")}`,
    });
  }

  const feeEst = estimateCopartCost({
    bid,
    retailValue: retail,
    titleType: lot.titleType ?? null,
    shipping,
    targetMarginPct,
  });

  // Resale ceiling for salvage/branded title vehicles is typically ~75% of clean retail ACV.
  const resaleMultiplier = /clean|clear/i.test(title) ? 0.92 : 0.76;
  const estResale = retail ? Math.round(retail * resaleMultiplier) : null;
  const allInWithMidRepair = Math.round(feeEst.totalOutTheDoor + mid);
  const projectedProfitMid = estResale !== null ? Math.round(estResale - allInWithMidRepair) : null;
  const projectedMarginPct =
    estResale && projectedProfitMid !== null
      ? Math.round((projectedProfitMid / estResale) * 1000) / 10
      : null;

  // Max safe bid so (bid + ~14% fees + shipping + midRepair) <= estResale * (1 - targetMarginPct/100)
  const maxSafeBid =
    estResale !== null
      ? Math.max(
          0,
          Math.round((estResale * (1 - targetMarginPct / 100) - shipping - mid - 250) / 1.14)
        )
      : null;

  let score = 50;
  if (projectedMarginPct !== null) score += Math.max(-35, Math.min(35, projectedMarginPct * 1.1));
  if (/runs and drives/i.test(cond)) score += 12;
  if (/^yes$/i.test(String(lot.keysPresent ?? ""))) score += 4;
  for (const rf of riskFlags) {
    if (rf.severity === "high") score -= 22;
    else if (rf.severity === "medium") score -= 7;
  }
  score = Math.max(0, Math.min(100, Math.round(score)));

  const hasFatal = riskFlags.some((r) => r.code === "NON_REPAIRABLE_TITLE");
  const verdict: "BUY" | "CONSIDER" | "PASS" =
    hasFatal || score < 40 ? "PASS" : score >= 68 ? "BUY" : "CONSIDER";

  return {
    lotNumber: lot.lotNumber,
    mode: "heuristic",
    verdict,
    confidence: retail ? 0.72 : 0.45,
    score,
    repairEstimate: { low, mid, high, basis: matched.label },
    costSummary: {
      targetBid: bid,
      copartFees: feeEst.totalCopartFees,
      shipping,
      allInWithMidRepair,
      retailValue: retail,
      projectedProfitMid,
      projectedMarginPct,
      maxSafeBid,
    },
    riskFlags,
    positives,
  };
}

/**
 * Enhances the heuristic underwriting report using Gemini 2.5 Flash Vision
 * when GEMINI_API_KEY is configured and the lot has photos. Falls back
 * seamlessly to the deterministic heuristic engine on any error or missing key.
 */
export async function analyzeLotWithAi(
  lot: LotForAnalysis,
  opts: { bid?: number; shipping?: number; targetMarginPct?: number; useVision?: boolean } = {}
): Promise<LotAnalysisResult> {
  const base = analyzeLotHeuristic(lot, opts);
  const apiKey = (process.env.GEMINI_API_KEY ?? "").trim();
  if (!apiKey || opts.useVision === false) return base;

  const extra = lot.extra && typeof lot.extra === "object" ? lot.extra : {};
  const archived = Array.isArray(extra.archived_images)
    ? extra.archived_images.filter((u): u is string => typeof u === "string")
    : [];
  const rawImgs = Array.isArray(lot.images)
    ? lot.images.filter((u): u is string => typeof u === "string")
    : [];
  const candidateUrls = (archived.length ? archived : rawImgs).slice(0, 4);

  const imageParts: Array<{ inlineData: { mimeType: string; data: string } }> = [];
  for (const url of candidateUrls) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(6000) });
      if (!r.ok) continue;
      const mime = (r.headers.get("content-type") ?? "image/jpeg").split(";")[0].trim();
      if (!mime.startsWith("image/")) continue;
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.byteLength === 0 || buf.byteLength > 4 * 1024 * 1024) continue;
      imageParts.push({ inlineData: { mimeType: mime, data: buf.toString("base64") } });
    } catch {
      /* ignore individual image fetch failure */
    }
  }

  const model = (process.env.GEMINI_VISION_MODEL ?? "gemini-3.5-flash-lite").trim();
  const prompt = `You are a professional auto auction damage appraiser. Inspect the vehicle metadata and photos and return ONLY valid JSON with keys:
{
  "airbagsDeployed": "yes" | "no" | "unknown",
  "structuralRisk": "low" | "medium" | "high",
  "floodIndicators": "none" | "possible" | "likely",
  "repairLowUsd": number,
  "repairMidUsd": number,
  "repairHighUsd": number,
  "verdict": "BUY" | "CONSIDER" | "PASS",
  "summary": "2-sentence concise appraisal"
}
Vehicle: ${lot.year ?? ""} ${lot.make ?? ""} ${lot.model ?? ""} ${lot.trim ?? ""}
Primary damage: ${lot.damage ?? "unknown"}, Secondary: ${lot.secondaryDamage ?? "none"}
Condition: ${lot.condition ?? "unknown"}, Title: ${lot.titleType ?? "unknown"}, Odometer: ${lot.odometerMiles ?? "unknown"}
Current bid: $${base.costSummary.targetBid}, Retail ACV: $${base.costSummary.retailValue ?? "unknown"}`;

  try {
    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }, ...imageParts] }],
          generationConfig: { responseMimeType: "application/json", temperature: 0.2 },
        }),
        signal: AbortSignal.timeout(15_000),
      }
    );
    if (!resp.ok) return base;
    const json = (await resp.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = json.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
    const parsed = JSON.parse(text) as Record<string, unknown>;

    const low = Number(parsed.repairLowUsd);
    const mid = Number(parsed.repairMidUsd);
    const high = Number(parsed.repairHighUsd);
    if (Number.isFinite(low) && Number.isFinite(mid) && Number.isFinite(high) && mid > 0) {
      base.repairEstimate = {
        low: Math.round(low),
        mid: Math.round(mid),
        high: Math.round(high),
        basis: `Gemini Vision (${imageParts.length} photo(s)) + metadata`,
      };
      base.costSummary.allInWithMidRepair = Math.round(
        base.costSummary.targetBid + base.costSummary.copartFees + base.costSummary.shipping + mid
      );
    }
    if (parsed.airbagsDeployed === "yes") {
      base.riskFlags.unshift({
        severity: "high",
        code: "AIRBAGS_DEPLOYED",
        message: "Vision inspection detected deployed airbags",
      });
    }
    if (parsed.verdict === "BUY" || parsed.verdict === "CONSIDER" || parsed.verdict === "PASS") {
      base.verdict = parsed.verdict;
    }
    base.mode = "gemini-vision";
    base.confidence = Math.min(0.95, 0.78 + imageParts.length * 0.04);
    base.visionFindings = {
      airbagsDeployed: String(parsed.airbagsDeployed ?? "unknown"),
      structuralRisk: String(parsed.structuralRisk ?? "unknown"),
      floodIndicators: String(parsed.floodIndicators ?? "none"),
      summary: typeof parsed.summary === "string" ? parsed.summary : undefined,
      imagesAnalyzed: imageParts.length,
    };
    return base;
  } catch {
    return base;
  }
}
