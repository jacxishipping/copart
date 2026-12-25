import test from "node:test";
import assert from "node:assert/strict";
import { buildLotWhere, buildLotOrderBy, isValidLotNumber } from "../shared/filters.mjs";
import { signWebhookPayload, isSafeWebhookUrl, WEBHOOK_EVENTS } from "../shared/notify.mjs";

test("buildLotWhere handles extended API facets, vin, retail range, hasBuyNow, hasImages", () => {
  const q = new URLSearchParams({
    model: "CAMRY",
    condition: "RUNS AND DRIVES",
    yard: "855",
    vin: "4T1BF1FK",
    hasBuyNow: "1",
    hasImages: "1",
    retailMin: "10000",
    retailMax: "35000",
  });
  const w = buildLotWhere(q);
  assert.deepEqual(w.model, { equals: "CAMRY", mode: "insensitive" });
  assert.deepEqual(w.condition, { equals: "RUNS AND DRIVES", mode: "insensitive" });
  assert.deepEqual(w.yard, { equals: "855", mode: "insensitive" });
  assert.deepEqual(w.vin, { startsWith: "4T1BF1FK", mode: "insensitive" });
  assert.deepEqual(w.buyNow, { gt: 0 });
  assert.deepEqual(w.imageCount, { gt: 0 });
  assert.deepEqual(w.retailValue, { gte: 10000, lte: 35000 });
});

test("buildLotOrderBy accepts buyNow and minBid", () => {
  assert.equal(buildLotOrderBy("buyNow", "asc").sort, "buyNow");
  assert.equal(buildLotOrderBy("minBid", "desc").sort, "minBid");
});

test("isValidLotNumber accepts 5-12 digits and rejects injection", () => {
  assert.equal(isValidLotNumber("77057916"), true);
  assert.equal(isValidLotNumber("1234"), false);
  assert.equal(isValidLotNumber("77057916; rm -rf /"), false);
});

test("signWebhookPayload produces deterministic sha256 hex signature", () => {
  const sig1 = signWebhookPayload("whsec_test", "1700000000", '{"title":"hi"}');
  const sig2 = signWebhookPayload("whsec_test", "1700000000", '{"title":"hi"}');
  const sigDiff = signWebhookPayload("whsec_other", "1700000000", '{"title":"hi"}');
  assert.match(sig1, /^sha256=[0-9a-f]{64}$/);
  assert.equal(sig1, sig2);
  assert.notEqual(sig1, sigDiff);
  assert.ok(WEBHOOK_EVENTS.includes("watch_target"));
  assert.equal(isSafeWebhookUrl("http://127.0.0.1:8080/hook"), false);
  assert.equal(isSafeWebhookUrl("https://hooks.example.com/copart"), true);
});
