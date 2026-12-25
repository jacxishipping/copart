import { randomBytes } from "node:crypto";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/auth";
import {
  WEBHOOK_EVENTS,
  isSafeWebhookUrl,
  isWebhookEvent,
  isWebhookKind,
  maskUrl,
} from "@/lib/notify";
import { ApiV1Error, corsPreflight, withApiV1 } from "@/lib/api-v1";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_WEBHOOKS = 10;

function shapeWebhook(w: {
  id: string;
  kind: string;
  url: string;
  chatId: string | null;
  secret: string | null;
  events: string[];
  enabled: boolean;
  createdAt: Date;
}) {
  return {
    id: w.id,
    kind: w.kind,
    url: maskUrl(w.url),
    chatId: w.chatId,
    hasSecret: Boolean(w.secret),
    events: w.events,
    enabled: w.enabled,
    createdAt: w.createdAt,
  };
}

export function OPTIONS() {
  return corsPreflight();
}

export function GET(req: Request) {
  return withApiV1(req, { scope: "read" }, async ({ principal }) => {
    const hooks = await prisma.webhook.findMany({
      where: { userId: principal!.userId },
      orderBy: { createdAt: "desc" },
    });
    return {
      data: hooks.map(shapeWebhook),
      meta: { total: hooks.length },
    };
  });
}

export function POST(req: Request) {
  return withApiV1(req, { scope: "write" }, async ({ principal }) => {
    const p = principal!;
    const body = await req.json().catch(() => ({}));
    const kind = body?.kind;
    const url = String(body?.url ?? "").trim();
    const chatId = body?.chatId ? String(body.chatId).trim() : null;

    if (!isWebhookKind(kind)) {
      throw new ApiV1Error(
        400,
        "INVALID_KIND",
        "kind must be one of: discord, slack, telegram, generic."
      );
    }
    if (!url || !isSafeWebhookUrl(url)) {
      throw new ApiV1Error(
        400,
        "INVALID_URL",
        "Provide a public http(s) URL (loopback and private networks are blocked)."
      );
    }
    if (kind === "telegram" && !chatId) {
      throw new ApiV1Error(400, "VALIDATION_ERROR", "Telegram webhooks require chatId.");
    }

    let events: string[] = ["watch_target", "search_match"];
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
      events = cleaned;
    }

    let secret: string | null = null;
    if (kind === "generic") {
      if (typeof body?.secret === "string" && body.secret.trim()) {
        if (body.secret.trim().length < 16) {
          throw new ApiV1Error(
            400,
            "INVALID_SECRET",
            "Webhook secret must be at least 16 characters."
          );
        }
        secret = body.secret.trim().slice(0, 128);
      } else if (body?.generateSecret === true) {
        secret = `whsec_${randomBytes(24).toString("base64url")}`;
      }
    }

    const count = await prisma.webhook.count({ where: { userId: p.userId } });
    if (count >= MAX_WEBHOOKS) {
      throw new ApiV1Error(
        409,
        "LIMIT_EXCEEDED",
        `Limit of ${MAX_WEBHOOKS} webhooks reached.`
      );
    }

    const created = await prisma.webhook.create({
      data: {
        userId: p.userId,
        kind,
        url: url.slice(0, 500),
        chatId,
        secret,
        events,
        enabled: true,
      },
    });

    await audit(
      { userId: p.userId, email: p.email, role: p.role, sessionId: p.apiKeyId ?? "session" },
      "api.webhook.create",
      created.id,
      { kind, events, hasSecret: Boolean(secret) }
    );

    return {
      status: 201,
      data: {
        ...shapeWebhook(created),
        // Shown once on creation when generated/provided so callers can verify HMAC signatures.
        ...(secret ? { secret } : {}),
      },
    };
  });
}
