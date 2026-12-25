import { prisma } from "@/lib/db";
import {
  PLAN_TIERS,
  getStripePriceIdForPlan,
  isPlanTier,
} from "@/lib/billing";
import { ApiV1Error, corsPreflight, withApiV1 } from "@/lib/api-v1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return corsPreflight();
}

/**
 * POST /api/v1/billing/checkout
 * Creates a Stripe Checkout Session for upgrading the authenticated account's API plan.
 */
export function POST(req: Request) {
  return withApiV1(req, { scope: "read" }, async ({ principal, url }) => {
    const p = principal!;
    const body = (await req.json().catch(() => ({}))) as {
      plan?: unknown;
      successUrl?: string;
      cancelUrl?: string;
    };

    const plan = body.plan;
    if (!isPlanTier(plan) || plan === "free") {
      throw new ApiV1Error(
        400,
        "INVALID_PLAN",
        "plan must be one of: pro, business, enterprise."
      );
    }

    const secretKey = (process.env.STRIPE_SECRET_KEY ?? "").trim();
    const priceId = getStripePriceIdForPlan(plan);
    if (!secretKey || !priceId) {
      throw new ApiV1Error(
        503,
        "STRIPE_NOT_CONFIGURED",
        `Stripe checkout is not configured. Set STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, and STRIPE_PRICE_${plan.toUpperCase()}.`
      );
    }

    const user = await prisma.user.findUnique({
      where: { id: p.userId },
      select: { id: true, email: true, stripeCustomerId: true },
    });
    if (!user) throw new ApiV1Error(404, "USER_NOT_FOUND", "User account not found.");

    const origin = url.origin;
    const successUrl =
      typeof body.successUrl === "string" && /^https?:\/\//i.test(body.successUrl)
        ? body.successUrl
        : `${origin}/api-keys?upgraded=${plan}`;
    const cancelUrl =
      typeof body.cancelUrl === "string" && /^https?:\/\//i.test(body.cancelUrl)
        ? body.cancelUrl
        : `${origin}/api-keys?checkout=cancelled`;

    const form = new URLSearchParams();
    form.set("mode", "subscription");
    form.set("line_items[0][price]", priceId);
    form.set("line_items[0][quantity]", "1");
    form.set("success_url", successUrl);
    form.set("cancel_url", cancelUrl);
    form.set("client_reference_id", user.id);
    form.set("metadata[userId]", user.id);
    form.set("metadata[plan]", plan);
    if (user.stripeCustomerId) form.set("customer", user.stripeCustomerId);
    else form.set("customer_email", user.email);

    const stripeRes = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secretKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
      signal: AbortSignal.timeout(15_000),
    });

    const stripeJson = (await stripeRes.json().catch(() => ({}))) as {
      id?: string;
      url?: string;
      error?: { message?: string };
    };
    if (!stripeRes.ok || !stripeJson.url) {
      throw new ApiV1Error(
        502,
        "STRIPE_ERROR",
        stripeJson.error?.message ?? `Stripe returned HTTP ${stripeRes.status}`
      );
    }

    return {
      status: 201,
      data: {
        sessionId: stripeJson.id,
        checkoutUrl: stripeJson.url,
        plan: PLAN_TIERS[plan],
      },
    };
  });
}
