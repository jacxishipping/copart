import { prisma } from "@/lib/db";
import { audit } from "@/lib/auth";
import { deliver } from "@/lib/notify";
import { ApiV1Error, corsPreflight, withApiV1 } from "@/lib/api-v1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return corsPreflight();
}

export function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> }
) {
  return withApiV1(req, { scope: "write" }, async ({ principal }) => {
    const p = principal!;
    const { id } = await ctx.params;
    const hook = await prisma.webhook.findFirst({
      where: { id, userId: p.userId },
    });
    if (!hook) {
      throw new ApiV1Error(404, "WEBHOOK_NOT_FOUND", `Webhook ${id} not found.`);
    }

    const res = await deliver(
      {
        kind: hook.kind as never,
        url: hook.url,
        chatId: hook.chatId,
        secret: hook.secret,
      },
      "Copart API test webhook",
      "Delivery succeeded. Signed payloads use X-Copart-Signature and X-Copart-Timestamp.",
      { event: "webhook_test", data: { webhookId: hook.id } }
    );

    await audit(
      { userId: p.userId, email: p.email, role: p.role, sessionId: p.apiKeyId ?? "session" },
      "api.webhook.test",
      id,
      { ok: res.ok }
    );

    return {
      status: res.ok ? 200 : 502,
      data: res,
    };
  });
}
