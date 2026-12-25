import { prisma } from "@/lib/db";
import { audit } from "@/lib/auth";
import { evaluateAlerts } from "@/lib/alerts";
import { deliver } from "@/lib/notify";
import { corsPreflight, withApiV1 } from "@/lib/api-v1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return corsPreflight();
}

export function POST(req: Request) {
  return withApiV1(req, { scope: "write" }, async ({ principal }) => {
    const p = principal!;
    const res = await evaluateAlerts(prisma as never, deliver as never, {
      onlyUserId: p.userId,
      via: `api-${p.userId}`,
    });
    await audit(
      { userId: p.userId, email: p.email, role: p.role, sessionId: p.apiKeyId ?? "session" },
      "api.alerts.evaluate",
      p.userId,
      { created: res.created, sent: res.sent, failed: res.failed }
    );
    return { data: res };
  });
}
