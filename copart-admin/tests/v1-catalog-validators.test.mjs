import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_BATCH_LOTS,
  validateVinParam,
  validateBatchLotNumbers,
  csvSafeCell,
  computeYearBand,
} from "../src/lib/v1-validators.ts";

test("validateVinParam rejects short/invalid VINs and accepts full or masked VINs", () => {
  assert.equal(validateVinParam("12345").ok, false);
  assert.equal(validateVinParam("BAD$VIN123").ok, false);

  const exact = validateVinParam("4t1bf1fk5gu123456");
  assert.equal(exact.ok, true);
  assert.equal(exact.vin, "4T1BF1FK5GU123456");
  assert.equal(exact.isExact, true);

  const masked = validateVinParam("4T1BF1FK***");
  assert.equal(masked.ok, true);
  assert.equal(masked.vin, "4T1BF1FK");
  assert.equal(masked.isExact, false);
});

test("validateBatchLotNumbers enforces 1..100 numeric lot numbers and deduplicates", () => {
  assert.equal(validateBatchLotNumbers([]).ok, false);
  assert.equal(validateBatchLotNumbers(["abc"]).ok, false);

  const tooMany = Array.from({ length: MAX_BATCH_LOTS + 1 }, (_, i) => String(80000000 + i));
  assert.equal(validateBatchLotNumbers(tooMany).ok, false);

  const valid = validateBatchLotNumbers(["77057916", 67277156, "77057916"]);
  assert.equal(valid.ok, true);
  assert.deepEqual(valid.lotNumbers, ["77057916", "67277156"]);
});

test("csvSafeCell neutralizes spreadsheet formula injection and quotes RFC4180", () => {
  assert.equal(csvSafeCell("=SUM(A1:A2)"), "'=SUM(A1:A2)");
  assert.equal(csvSafeCell('Toyota, "Camry"'), '"Toyota, ""Camry"""');
  assert.equal(csvSafeCell(null), "");
});

test("computeYearBand builds bounded string range", () => {
  assert.deepEqual(computeYearBand("2021", 2), { gte: "2019", lte: "2023" });
  assert.equal(computeYearBand(null), null);
});
