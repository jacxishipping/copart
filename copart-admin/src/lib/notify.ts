/**
 * Alert delivery, defined in `shared/notify.mjs` so the worker image (which
 * does not ship `src/`) can send through the same implementation the API uses.
 */
export {
  WEBHOOK_KINDS,
  WEBHOOK_EVENTS,
  isWebhookKind,
  isWebhookEvent,
  isSafeWebhookUrl,
  signWebhookPayload,
  deliver,
  deliverWithRetry,
  maskUrl,
} from "../../shared/notify.mjs";

export type WebhookKind = "discord" | "slack" | "telegram" | "generic";
export type WebhookEvent =
  | "watch_target"
  | "search_match"
  | "lot_refreshed"
  | "bid_changed"
  | "auction_starting_soon"
  | "buy_now_dropped"
  | "lot_sold"
  | "job_completed";
export type Delivery = {
  kind: WebhookKind;
  url: string;
  chatId?: string | null;
  secret?: string | null;
};
export type DeliveryResult = { ok: boolean; status?: number; error?: string };
