/**
 * Multi-tenant SaaS plan catalog & zero-dependency Stripe webhook HMAC-SHA256 verifier.
 * Pure TypeScript (no server-only / DB imports) so Node 26 unit tests verify it directly.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export type PlanTierId = "free" | "pro" | "business" | "enterprise";

export type PlanTier = {
  id: PlanTierId;
  name: string;
  priceMonthlyUsd: number | null;
  rateLimitPerMin: number;
  monthlyQuota: number | null; // null = unlimited
  includedScopes: string[];
  features: string[];
};

export const PLAN_TIERS: Record<PlanTierId, PlanTier> = {
  free: {
    id: "free",
    name: "Free Developer",
    priceMonthlyUsd: 0,
    rateLimitPerMin: 60,
    monthlyQuota: 5_000,
    includedScopes: ["read"],
    features: [
      "REST, GraphQL & MCP catalog search",
      "60 requests/min · 5,000 requests/month",
      "Copart fee calculator & VIN decoder",
    ],
  },
  pro: {
    id: "pro",
    name: "Pro Trader",
    priceMonthlyUsd: 49,
    rateLimitPerMin: 300,
    monthlyQuota: 100_000,
    includedScopes: ["read", "write"],
    features: [
      "300 requests/min · 100,000 requests/month",
      "Watchlists, saved alerts & HMAC webhooks",
      "Real-time SSE stream, Market Comps & AI analysis",
    ],
  },
  business: {
    id: "business",
    name: "Business / Fleet",
    priceMonthlyUsd: 199,
    rateLimitPerMin: 1_200,
    monthlyQuota: 1_000_000,
    includedScopes: ["read", "write", "jobs"],
    features: [
      "1,200 requests/min · 1,000,000 requests/month",
      "On-demand lot refreshes & Cloudflare R2 archiving",
      "ConnectRPC bulk streaming (up to 50k lots/stream)",
    ],
  },
  enterprise: {
    id: "enterprise",
    name: "Enterprise",
    priceMonthlyUsd: null,
    rateLimitPerMin: 5_000,
    monthlyQuota: null,
    includedScopes: ["read", "write", "jobs", "admin"],
    features: [
      "5,000+ requests/min · unlimited monthly quota",
      "Dedicated proxies, IAAI + Copart ingestion & custom SLA",
    ],
  },
};

export function isPlanTier(v: unknown): v is PlanTierId {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(PLAN_TIERS, v);
}

export function getStripePriceIdForPlan(plan: PlanTierId): string | null {
  const map: Record<PlanTierId, string | undefined> = {
    free: undefined,
    pro: process.env.STRIPE_PRICE_PRO,
    business: process.env.STRIPE_PRICE_BUSINESS,
    enterprise: process.env.STRIPE_PRICE_ENTERPRISE,
  };
  return (map[plan] ?? "").trim() || null;
}

export function planFromStripePriceId(priceId: string | null | undefined): PlanTierId | null {
  const pid = (priceId ?? "").trim();
  if (!pid) return null;
  for (const id of ["pro", "business", "enterprise"] as const) {
    if (getStripePriceIdForPlan(id) === pid) return id;
  }
  return null;
}

/**
 * Verify Stripe-Signature header (`t=<unix>,v1=<hex>`) using HMAC-SHA256 and
 * constant-time comparison with replay-window protection.
 */
export function verifyStripeWebhookSignature(
  rawBody: string,
  sigHeader: string | null | undefined,
  secret: string,
  opts: { toleranceSec?: number; nowSec?: number } = {}
): { ok: true; timestamp: number } | { ok: false; error: string } {
  if (!sigHeader || !secret) {
    return { ok: false, error: "Missing Stripe-Signature header or webhook secret." };
  }
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of sigHeader.split(",")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k === "t") {
      const n = Number(v);
      if (Number.isFinite(n)) timestamp = Math.trunc(n);
    } else if (k === "v1" && /^[0-9a-f]{64}$/i.test(v)) {
      signatures.push(v.toLowerCase());
    }
  }
  if (timestamp === null || signatures.length === 0) {
    return { ok: false, error: "Malformed Stripe-Signature header." };
  }

  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
  const tolerance = opts.toleranceSec ?? 300;
  if (Math.abs(nowSec - timestamp) > tolerance) {
    return { ok: false, error: "Stripe webhook timestamp outside tolerance window." };
  }

  const expected = createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`, "utf8")
    .digest("hex");
  const expBuf = Buffer.from(expected, "hex");

  for (const sig of signatures) {
    const sigBuf = Buffer.from(sig, "hex");
    if (sigBuf.length === expBuf.length && timingSafeEqual(sigBuf, expBuf)) {
      return { ok: true, timestamp };
    }
  }
  return { ok: false, error: "Invalid Stripe webhook signature." };
}
