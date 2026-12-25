import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_REFRESH_LOTS,
  parseRefreshLotNumbers,
  buildJobArgv,
} from "../shared/jobs.mjs";

test("parseRefreshLotNumbers validates, deduplicates, and caps lot numbers", () => {
  const ok = parseRefreshLotNumbers(["77057916", "67277156", "77057916"]);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.lotNumbers, ["77057916", "67277156"]);

  assert.equal(parseRefreshLotNumbers([]).ok, false);
  assert.equal(parseRefreshLotNumbers(["123;rm -rf /"]).ok, false);
  assert.equal(parseRefreshLotNumbers(["1234"]).ok, false);

  const tooMany = Array.from({ length: MAX_REFRESH_LOTS + 1 }, (_, i) => String(70000000 + i));
  assert.equal(parseRefreshLotNumbers(tooMany).ok, false);
});

test("buildJobArgv constructs allowlisted argv for catalog, incremental, enrich, and refresh", () => {
  assert.deepEqual(buildJobArgv("catalog", {}), ["-m", "copart", "full", "--once"]);
  assert.deepEqual(buildJobArgv("incremental", { maxYards: 10 }), [
    "-m",
    "copart",
    "incremental",
    "--once",
    "--max-yards",
    "10",
  ]);
  assert.deepEqual(buildJobArgv("enrich", { maxLots: 50 }), [
    "-m",
    "copart",
    "enrich",
    "--max-lots",
    "50",
  ]);
  assert.deepEqual(buildJobArgv("refresh", { lotNumbers: ["77057916", "67277156"] }), [
    "-m",
    "copart",
    "lot",
    "77057916",
    "67277156",
  ]);
  assert.equal(buildJobArgv("refresh", { lotNumbers: ["bad!"] }), null);
  assert.equal(buildJobArgv("unknown", {}), null);
});
