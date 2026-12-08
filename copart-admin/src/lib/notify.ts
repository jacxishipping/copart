/**
 * Alert delivery, defined in `shared/notify.mjs` so the worker image (which
 * does not ship `src/`) can send through the same implementation the API uses.
 */
export {
  WEBHOOK_KINDS,
  isWebhookKind,
  isSafeWebhookUrl,
  deliver,
  maskUrl,
} from "../../shared/notify.mjs";

export type WebhookKind = "discord" | "slack" | "telegram" | "generic";
export type Delivery = {
  kind: WebhookKind;
  url: string;
  chatId?: string | null;
};
export type DeliveryResult = { ok: boolean; status?: number; error?: string };
