import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import {
  PLAN_TIERS,
  isPlanTier,
  planFromStripePriceId,
  verifyStripeWebhookSignature,
  type PlanTierId,
} from "@/lib/billing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function applyPlanToUser(
  userId: string,
  plan: PlanTierId,
  stripeCustomerId?: string | null,
  stripeSubscriptionId?: string | null
) {
  const tier = PLAN_TIERS[plan];
  await prisma.user.update({
    where: { id: userId },
    data: {
      plan,
      ...(stripeCustomerId !== undefined ? { stripeCustomerId } : {}),
      ...(stripeSubscriptionId !== undefined ? { stripeSubscriptionId } : {}),
    },
  });
  // Automatically apply the plan's rate limit & monthly quota to all active API keys.
  await prisma.apiKey.updateMany({
    where: { userId, revokedAt: null },
    data: {
      rateLimitPerMin: tier.rateLimitPerMin,
      monthlyQuota: tier.monthlyQuota,
    },
  });
}

/**
 * POST /api/webhooks/stripe
 * Verified Stripe billing webhook that upgrades/downgrades user plans and
 * auto-provisions API key rate limits & monthly quotas.
 */
export async function POST(req: Request) {
  const secret = (process.env.STRIPE_WEBHOOK_SECRET ?? "").trim();
  if (!secret) {
    return NextResponse.json(
      { error: "STRIPE_WEBHOOK_SECRET is not configured." },
      { status: 503 }
    );
  }

  const rawBody = await req.text();
  const sig = req.headers.get("stripe-signature");
  const verified = verifyStripeWebhookSignature(rawBody, sig, secret);
  if (!verified.ok) {
    return NextResponse.json({ error: verified.error }, { status: 400 });
  }

  let event: { type?: string; data?: { object?: Record<string, unknown> } };
  try {
    event = JSON.parse(rawBody) as typeof event;
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  const obj = event.data?.object ?? {};
  const meta = (obj.metadata as Record<string, unknown> | undefined) ?? {};

  switch (event.type) {
    case "checkout.session.completed": {
      const userId = String(meta.userId ?? obj.client_reference_id ?? "").trim();
      const planRaw = meta.plan;
      const customerId = typeof obj.customer === "string" ? obj.customer : null;
      const subId = typeof obj.subscription === "string" ? obj.subscription : null;
      if (userId && isPlanTier(planRaw)) {
        await applyPlanToUser(userId, planRaw, customerId, subId);
      }
      break;
    }

    case "customer.subscription.updated": {
      const customerId = typeof obj.customer === "string" ? obj.customer : null;
      const subId = typeof obj.id === "string" ? obj.id : null;
      const status = String(obj.status ?? "");
      const items = (obj.items as { data?: Array<{ price?: { id?: string } }> } | undefined)?.data;
      const priceId = items?.[0]?.price?.id;
      const detectedPlan = planFromStripePriceId(priceId);
      if (customerId) {
        const user = await prisma.user.findFirst({
          where: { stripeCustomerId: customerId },
          select: { id: true },
        });
        if (user) {
          const targetPlan: PlanTierId =
            status === "active" || status === "trialing"
              ? detectedPlan ?? "pro"
              : "free";
          await applyPlanToUser(user.id, targetPlan, customerId, subId);
        }
      }
      break;
    }

    case "customer.subscription.deleted": {
      const customerId = typeof obj.customer === "string" ? obj.customer : null;
      if (customerId) {
        const user = await prisma.user.findFirst({
          where: { stripeCustomerId: customerId },
          select: { id: true },
        });
        if (user) {
          await applyPlanToUser(user.id, "free", customerId, null);
        }
      }
      break;
    }
  }

  return NextResponse.json({ received: true, type: event.type ?? "unknown" });
}
