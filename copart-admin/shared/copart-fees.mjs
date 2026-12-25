/**
 * Copart out-the-door fee & deal-margin estimator.
 *
 * Uses Copart's standard tiered buyer-fee schedule (secured payment, standard
 * salvage/non-clean vs clean title), virtual live-bid fee tiers, gate fee ($79),
 * environmental fee ($15), and title pickup/mailing fee ($20).
 * Plain ESM so both API routes and worker/client code can share it.
 */

const GATE_FEE = 79;
const ENVIRONMENTAL_FEE = 15;
const TITLE_FEE = 20;

/** Standard Copart buyer fee tiers (USD). */
function computeBuyerFee(bid, isCleanTitle = false) {
  if (bid <= 0) return 0;
  // Clean-title vehicles carry a modest surcharge at mid tiers on Copart.
  const mult = isCleanTitle ? 1.08 : 1.0;
  let base = 0;
  if (bid < 50) base = 25;
  else if (bid < 100) base = 45;
  else if (bid < 200) base = 80;
  else if (bid < 300) base = 130;
  else if (bid < 400) base = 137.5;
  else if (bid < 500) base = 145;
  else if (bid < 600) base = 165;
  else if (bid < 700) base = 180;
  else if (bid < 800) base = 200;
  else if (bid < 900) base = 215;
  else if (bid < 1000) base = 230;
  else if (bid < 1200) base = 250;
  else if (bid < 1400) base = 290;
  else if (bid < 1600) base = 330;
  else if (bid < 1800) base = 365;
  else if (bid < 2000) base = 400;
  else if (bid < 2500) base = 440;
  else if (bid < 3000) base = 490;
  else if (bid < 3500) base = 540;
  else if (bid < 4000) base = 590;
  else if (bid < 4500) base = 640;
  else if (bid < 5000) base = 665;
  else if (bid < 6000) base = 700;
  else if (bid < 7500) base = 745;
  else if (bid < 10000) base = 790;
  else if (bid < 15000) base = 840;
  else base = bid * 0.06;

  return Math.round(base * mult * 100) / 100;
}

/** Copart internet / virtual live bid fee tiers (USD). */
function computeVirtualBidFee(bid) {
  if (bid < 100) return 0;
  if (bid < 500) return 49;
  if (bid < 1000) return 59;
  if (bid < 1500) return 79;
  if (bid < 2000) return 89;
  if (bid < 4000) return 99;
  if (bid < 6000) return 109;
  if (bid < 8000) return 139;
  return 149;
}

/**
 * Estimate full out-the-door cost and deal margin for a Copart lot.
 * @param {{ bid: number, retailValue?: number | null, titleType?: string | null, shipping?: number | null, targetMarginPct?: number | null }} opts
 */
export function estimateCopartCost(opts) {
  const bid = Math.max(0, Number(opts?.bid ?? 0) || 0);
  const retailValue = Math.max(0, Number(opts?.retailValue ?? 0) || 0);
  const shipping = Math.max(0, Number(opts?.shipping ?? 0) || 0);
  const targetMarginPct = Math.min(
    80,
    Math.max(5, Number(opts?.targetMarginPct ?? 35) || 35)
  );
  const isCleanTitle = /clean/i.test(String(opts?.titleType ?? ""));

  const buyerFee = computeBuyerFee(bid, isCleanTitle);
  const virtualBidFee = computeVirtualBidFee(bid);
  const gateFee = bid > 0 ? GATE_FEE : 0;
  const environmentalFee = bid > 0 ? ENVIRONMENTAL_FEE : 0;
  const titleFee = bid > 0 ? TITLE_FEE : 0;
  const totalCopartFees =
    Math.round((buyerFee + virtualBidFee + gateFee + environmentalFee + titleFee) * 100) / 100;
  const totalOutTheDoor = Math.round((bid + totalCopartFees + shipping) * 100) / 100;

  const estimatedEquity =
    retailValue > 0 ? Math.round((retailValue - totalOutTheDoor) * 100) / 100 : null;
  const discountPct =
    retailValue > 0
      ? Math.round(((retailValue - totalOutTheDoor) / retailValue) * 1000) / 10
      : null;

  // Approximate maximum bid that preserves targetMarginPct below retailValue after fees + shipping.
  let recommendedMaxBid = null;
  if (retailValue > 0) {
    const targetOutTheDoor = retailValue * (1 - targetMarginPct / 100);
    let lo = 0;
    let hi = Math.max(0, targetOutTheDoor);
    for (let i = 0; i < 20; i++) {
      const mid = (lo + hi) / 2;
      const fees =
        computeBuyerFee(mid, isCleanTitle) +
        computeVirtualBidFee(mid) +
        GATE_FEE +
        ENVIRONMENTAL_FEE +
        TITLE_FEE;
      if (mid + fees + shipping <= targetOutTheDoor) lo = mid;
      else hi = mid;
    }
    recommendedMaxBid = Math.max(0, Math.floor(lo / 50) * 50);
  }

  return {
    bid,
    isCleanTitle,
    buyerFee,
    virtualBidFee,
    gateFee,
    environmentalFee,
    titleFee,
    totalCopartFees,
    shipping,
    totalOutTheDoor,
    retailValue: retailValue || null,
    estimatedEquity,
    discountPct,
    targetMarginPct,
    recommendedMaxBid,
  };
}
