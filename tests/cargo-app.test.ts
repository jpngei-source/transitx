import { test } from "node:test";
import assert from "node:assert/strict";
import { cargoReadyAt, hoursLeft, isNeededNow, nairobiDay, parseCm, parseKg } from "../apps/mobile/src/lib/cargo.ts";

test("weights are whole kilograms from 1 to 60,000", () => {
  assert.equal(parseKg("1000"), 1000);
  assert.equal(parseKg("1,500 kg"), 1500);
  assert.equal(parseKg("60000"), 60000);
  assert.equal(parseKg("60001"), null, "above the largest trailer");
  assert.equal(parseKg("0"), null);
  assert.equal(parseKg("12.5"), null, "whole kilograms only");
  assert.equal(parseKg("-5"), null);
  assert.equal(parseKg(""), null);
  assert.equal(parseKg("3500", 3000), null, "a custom limit is respected");
});

test("sizes are optional, but a typed size must be sensible", () => {
  assert.equal(parseCm("", 300), null, "empty means not given");
  assert.equal(parseCm("  ", 300), null);
  assert.equal(parseCm("120", 300), 120);
  assert.equal(parseCm("301", 300), undefined, "over the limit is invalid");
  assert.equal(parseCm("0", 300), undefined);
  assert.equal(parseCm("1.2", 300), undefined);
});

test("ready times follow the quick choices, in Nairobi time", () => {
  const now = new Date("2026-12-05T07:00:00Z"); // 10:00 in Nairobi on the 5th
  assert.equal(cargoReadyAt("2026-12-05", "now", now).toISOString(), now.toISOString());
  assert.equal(cargoReadyAt("2026-12-05", "any", now).toISOString(), "2026-12-05T10:00:00.000Z", "later today is three hours on");
  assert.equal(cargoReadyAt("2026-12-06", "morning", now).toISOString(), "2026-12-06T05:00:00.000Z", "08:00 EAT");
  assert.equal(cargoReadyAt("2026-12-06", "afternoon", now).toISOString(), "2026-12-06T10:00:00.000Z");
  assert.equal(cargoReadyAt("2026-12-06", "evening", now).toISOString(), "2026-12-06T14:00:00.000Z");
  assert.equal(cargoReadyAt("2026-12-08", "any", now).toISOString(), "2026-12-08T05:00:00.000Z");
  assert.equal(cargoReadyAt("2026-12-05", "morning", now).toISOString(), now.toISOString(), "a part of today already under way means now");
  const late = new Date("2026-12-04T22:30:00Z"); // already 01:30 on the 5th in Nairobi
  assert.equal(cargoReadyAt("2026-12-05", "afternoon", late).toISOString(), "2026-12-05T10:00:00.000Z", "uses the Nairobi date, not UTC");
});

test("a load ready within two hours is needed now", () => {
  const now = Date.parse("2026-12-05T07:00:00Z");
  assert.equal(isNeededNow("2026-12-05T07:00:00Z", now), true);
  assert.equal(isNeededNow("2026-12-05T09:00:00Z", now), true);
  assert.equal(isNeededNow("2026-12-05T09:01:00Z", now), false);
});

test("return-trip days follow the Nairobi calendar", () => {
  assert.equal(nairobiDay(0, new Date("2026-12-04T20:59:00Z")), "2026-12-04");
  assert.equal(nairobiDay(0, new Date("2026-12-04T21:00:00Z")), "2026-12-05", "midnight in Nairobi");
  assert.equal(nairobiDay(2, new Date("2026-12-31T10:00:00Z")), "2027-01-02");
});

test("time left on a request never goes negative", () => {
  const now = Date.parse("2026-12-04T10:00:00Z");
  assert.equal(hoursLeft("2026-12-05T10:00:00Z", now), "24 h 00 min");
  assert.equal(hoursLeft("2026-12-04T11:05:00Z", now), "1 h 05 min");
  assert.equal(hoursLeft("2026-12-04T10:12:30Z", now), "12 min");
  assert.equal(hoursLeft("2026-12-04T09:00:00Z", now), "0 min");
});
