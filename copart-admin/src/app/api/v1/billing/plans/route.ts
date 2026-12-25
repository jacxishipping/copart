import { prisma } from "@/lib/db";
import { authenticateApiRequest } from "@/lib/api-auth";
import { PLAN_TIERS, getStripePriceIdForPlan } from "@/lib/billing";
import { corsPreflight, withApiV1 } from "@/lib/api-v1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return corsPreflight();
}

/**
 * GET /api/v1/billing/plans
 * Public SaaS plan catalog; if authenticated, also returns the caller's active plan
 * and current-month API request usage.
 */
export function GET(req: Request) {
  return withApiV1(req, { scope: null }, async () => {
    const stripeConfigured = Boolean((process.env.STRIPE_SECRET_KEY ?? "").trim());
    let current: Record<string, unknown> | null = null;

    try {
      const principal = await authenticateApiRequest(req, "read");
      const user = await prisma.user.findUnique({
        where: { id: principal.userId },
        select: { id: true, email: true, plan: true, stripeCustomerId: true },
      });
      if (user) {
        const now = new Date();
        const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
        const usedThisMonth = await prisma.apiRequestLog.count({
          where: { userId: user.id, createdAt: { gte: monthStart } },
        });
        current = {
          email: user.email,
          plan: user.plan,
          hasStripeCustomer: Boolean(user.stripeCustomerId),
          usedThisMonth,
        };
      }
    } catch {
      /* unauthenticated callers receive public plan catalog only */
    }

    return {
      data: {
        stripeConfigured,
        plans: Object.values(PLAN_TIERS).map((tier) => ({
          ...tier,
          checkoutAvailable:
            stripeConfigured && tier.id !== "free" && Boolean(getStripePriceIdForPlan(tier.id)),
        })),
        current,
      },
    };
  });
}
