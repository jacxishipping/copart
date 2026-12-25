import test from "node:test";
import assert from "node:assert/strict";
import { estimateCopartCost } from "../shared/copart-fees.mjs";
import { WEBHOOK_EVENTS } from "../shared/notify.mjs";
import { parseYardsFilter, parseStatesFilter, buildJobArgv } from "../shared/jobs.mjs";

test("estimateCopartCost computes tiered buyer/virtual/gate/env fees and margin vs retailValue", () => {
  const est = estimateCopartCost({ bid: 5000, retailValue: 14000, shipping: 650 });
  assert.equal(est.bid, 5000);
  assert.ok(est.buyerFee > 0);
  assert.ok(est.virtualBidFee > 0);
  assert.equal(est.gateFee, 79);
  assert.equal(est.environmentalFee, 15);
  assert.equal(est.shipping, 650);
  assert.equal(
    est.totalOutTheDoor,
    +(est.bid + est.totalCopartFees + est.shipping).toFixed(2)
  );
  assert.ok(est.discountPct > 0 && est.discountPct < 100);
  assert.ok(est.recommendedMaxBid > 0);

  // Higher bid tier yields higher buyer fee
  const high = estimateCopartCost({ bid: 20000, retailValue: 35000 });
  assert.ok(high.buyerFee > est.buyerFee);
});

test("WEBHOOK_EVENTS includes all rich lifecycle events", () => {
  for (const ev of [
    "watch_target",
    "search_match",
    "lot_refreshed",
    "bid_changed",
    "auction_starting_soon",
    "buy_now_dropped",
    "lot_sold",
    "job_completed",
  ]) {
    assert.ok(WEBHOOK_EVENTS.includes(ev), `Missing event ${ev}`);
  }
});

test("parseYardsFilter and parseStatesFilter validate and feed targeted buildJobArgv", () => {
  const y = parseYardsFilter(["855", "12", "855"]);
  assert.equal(y.ok, true);
  assert.deepEqual(y.yards, ["855", "12"]);
  assert.equal(parseYardsFilter(["855;rm"]).ok, false);

  const s = parseStatesFilter(["ca", "TX", "CA"]);
  assert.equal(s.ok, true);
  assert.deepEqual(s.states, ["CA", "TX"]);
  assert.equal(parseStatesFilter(["CALIFORNIA"]).ok, false);

  assert.deepEqual(buildJobArgv("catalog", { yards: ["855", "12"], states: ["CA"] }), [
    "-m",
    "copart",
    "full",
    "--once",
    "--yards",
    "855,12",
    "--states",
    "CA",
  ]);
  assert.deepEqual(buildJobArgv("incremental", { yards: ["855"] }), [
    "-m",
    "copart",
    "incremental",
    "--once",
    "--yards",
    "855",
  ]);
});
