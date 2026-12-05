import { test } from "node:test";
import assert from "node:assert/strict";
import { daysLeft, displayPhone, EMERGENCY_NUMBERS, normaliseKenyanMobile, openFor } from "../apps/mobile/src/lib/roadHelp.ts";

test("Kenyan mobile numbers are read the way people type them", () => {
  assert.equal(normaliseKenyanMobile("0712 345 678"), "254712345678");
  assert.equal(normaliseKenyanMobile("+254 110 000 111"), "254110000111");
  assert.equal(normaliseKenyanMobile("712345678"), "254712345678");
  assert.equal(normaliseKenyanMobile("0201234567"), null, "landlines are not accepted");
  assert.equal(normaliseKenyanMobile("12345"), null);
  assert.equal(displayPhone("254712345678"), "0712 345 678");
});

test("paid days and open time count down and never go below zero", () => {
  const now = Date.parse("2026-12-05T07:00:00Z");
  assert.equal(daysLeft(null, now), null);
  assert.equal(daysLeft("2027-01-04T07:00:00Z", now), 30);
  assert.equal(daysLeft("2026-12-05T08:00:00Z", now), 1, "part of a day counts as a day");
  assert.equal(daysLeft("2026-12-01T07:00:00Z", now), 0);
  assert.equal(openFor("2026-12-06T06:50:00Z", now), "23 h 50 min");
  assert.equal(openFor("2026-12-05T07:30:00Z", now), "30 min");
  assert.equal(openFor("2026-12-05T06:00:00Z", now), "0 min");
});

test("emergency numbers are the public ones", () => {
  assert.deepEqual(EMERGENCY_NUMBERS.map((e) => e.number), ["999", "112", "1199"]);
});
