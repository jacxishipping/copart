import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireRole, HttpError, audit } from "@/lib/auth";
import {
  deliver,
  isSafeWebhookUrl,
  isWebhookKind,
  maskUrl,
} from "@/lib/notify";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_WEBHOOKS = 5;

/**
 * Never return the full URL: the path is the credential, and this response is
 * readable by anyone with the session.
 */
function shape(w: {
  id: string;
  kind: string;
  url: string;
  chatId: string | null;
  enabled: boolean;
  createdAt: Date;
}) {
  return {
    id: w.id,
    kind: w.kind,
    // Telegram's bot token is in the path, so masking hides one shared secret.
    url: maskUrl(w.url),
    urlEnding: (() => {
      try {
        return new URL(w.url).pathname.slice(-4);
      } catch {
        return "";
      }
    })(),
    chatId: w.chatId,
    enabled: w.enabled,
    createdAt: w.createdAt,
  };
}

export async function GET() {
  try {
    const p = await requireRole("viewer");
    const hooks = await prisma.webhook.findMany({
      where: { userId: p.userId },
      orderBy: { createdAt: "desc" },
    });
    return NextResponse.json({ webhooks: hooks.map(shape) });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "error" },
      { status }
    );
  }
}

export async function POST(req: Request) {
  try {
    const p = await requireRole("viewer");
    const body = await req.json().catch(() => ({}));

    // `test` re-sends to an existing row without exposing its URL to the client.
    if (body?.action === "test") {
      const id = String(body?.id ?? "");
      const hook = await prisma.webhook.findFirst({
        where: { id, userId: p.userId },
      });
      if (!hook) {
        return NextResponse.json({ error: "not found" }, { status: 404 });
      }
      const res = await deliver(
        { kind: hook.kind as never, url: hook.url, chatId: hook.chatId },
        "Copart test alert",
        "Delivery works. You will get price and search alerts here."
      );
      await audit(p, "webhook.test", id, { ok: res.ok });
      return NextResponse.json(res, { status: res.ok ? 200 : 502 });
    }

    const kind = body?.kind;
    const url = String(body?.url ?? "").trim();
    const chatId = body?.chatId ? String(body.chatId).trim() : null;

    if (!isWebhookKind(kind)) {
      return NextResponse.json({ error: "Unknown channel" }, { status: 400 });
    }
    if (!url) {
      return NextResponse.json({ error: "url is required" }, { status: 400 });
    }
    if (!isSafeWebhookUrl(url)) {
      return NextResponse.json(
        { error: "Use a public http(s) URL (localhost is not allowed)." },
        { status: 400 }
      );
    }
    if (kind === "telegram" && !chatId) {
      return NextResponse.json(
        { error: "Telegram needs a chat id" },
        { status: 400 }
      );
    }

    const count = await prisma.webhook.count({ where: { userId: p.userId } });
    if (count >= MAX_WEBHOOKS) {
      return NextResponse.json(
        { error: `Limit of ${MAX_WEBHOOKS} delivery targets reached.` },
        { status: 409 }
      );
    }

    const created = await prisma.webhook.create({
      data: { userId: p.userId, kind, url: url.slice(0, 500), chatId, enabled: true },
    });
    await audit(p, "webhook.create", created.id, { kind });
    return NextResponse.json({ webhook: shape(created) }, { status: 201 });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "error" },
      { status }
    );
  }
}

export async function PATCH(req: Request) {
  try {
    const p = await requireRole("viewer");
    const body = await req.json().catch(() => ({}));
    const id = String(body?.id ?? "");
    const enabled = Boolean(body?.enabled);
    // Scoped by userId so one user cannot toggle another's target.
    const res = await prisma.webhook.updateMany({
      where: { id, userId: p.userId },
      data: { enabled },
    });
    if (res.count === 0) {
      return NextResponse.json({ error: "not found" }, { status: 404 });
    }
    await audit(p, "webhook.update", id, { enabled });
    return NextResponse.json({ ok: true });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "error" },
      { status }
    );
  }
}

export async function DELETE(req: Request) {
  try {
    const p = await requireRole("viewer");
    const id = new URL(req.url).searchParams.get("id");
    if (!id) {
      return NextResponse.json({ error: "id is required" }, { status: 400 });
    }
    const res = await prisma.webhook.deleteMany({ where: { id, userId: p.userId } });
    if (res.count === 0) {
      return NextResponse.json({ error: "not found" }, { status: 404 });
    }
    await audit(p, "webhook.delete", id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "error" },
      { status }
    );
  }
}
