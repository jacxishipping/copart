import { prisma } from "@/lib/db";
import { audit } from "@/lib/auth";
import { WEBHOOK_EVENTS, isWebhookEvent, maskUrl } from "@/lib/notify";
import { ApiV1Error, corsPreflight, withApiV1 } from "@/lib/api-v1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return corsPreflight();
}

export function PATCH(
  req: Request,
  ctx: { params: Promise<{ id: string }> }
) {
  return withApiV1(req, { scope: "write" }, async ({ principal }) => {
    const p = principal!;
    const { id } = await ctx.params;
    const existing = await prisma.webhook.findFirst({
      where: { id, userId: p.userId },
    });
    if (!existing) {
      throw new ApiV1Error(404, "WEBHOOK_NOT_FOUND", `Webhook ${id} not found.`);
    }

    const body = await req.json().catch(() => ({}));
    const data: Record<string, unknown> = {};
    if (body?.enabled !== undefined) data.enabled = Boolean(body.enabled);
    if (body?.events !== undefined) {
      if (!Array.isArray(body.events) || body.events.length === 0) {
        throw new ApiV1Error(
          400,
          "INVALID_EVENTS",
          `events must be a non-empty subset of: ${WEBHOOK_EVENTS.join(", ")}.`
        );
      }
      const cleaned: string[] = [];
      for (const ev of body.events) {
        if (!isWebhookEvent(ev)) {
          throw new ApiV1Error(400, "INVALID_EVENTS", `Unknown event: ${String(ev)}`);
        }
        if (!cleaned.includes(ev)) cleaned.push(ev);
      }
      data.events = cleaned;
    }

    const updated = await prisma.webhook.update({ where: { id }, data: data as never });
    await audit(
      { userId: p.userId, email: p.email, role: p.role, sessionId: p.apiKeyId ?? "session" },
      "api.webhook.update",
      id
    );

    return {
      data: {
        id: updated.id,
        kind: updated.kind,
        url: maskUrl(updated.url),
        chatId: updated.chatId,
        hasSecret: Boolean(updated.secret),
        events: updated.events,
        enabled: updated.enabled,
        createdAt: updated.createdAt,
      },
    };
  });
}

export function DELETE(
  req: Request,
  ctx: { params: Promise<{ id: string }> }
) {
  return withApiV1(req, { scope: "write" }, async ({ principal }) => {
    const p = principal!;
    const { id } = await ctx.params;
    const res = await prisma.webhook.deleteMany({
      where: { id, userId: p.userId },
    });
    if (res.count === 0) {
      throw new ApiV1Error(404, "WEBHOOK_NOT_FOUND", `Webhook ${id} not found.`);
    }
    await audit(
      { userId: p.userId, email: p.email, role: p.role, sessionId: p.apiKeyId ?? "session" },
      "api.webhook.delete",
      id
    );
    return { data: { deleted: true, id } };
  });
}
