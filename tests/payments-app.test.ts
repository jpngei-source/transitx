import { test } from "node:test";
import assert from "node:assert/strict";
import { countdown, priceToMinor } from "../apps/mobile/src/lib/quotes.ts";
import { feeProblem, parseShillings } from "../apps/mobile/src/lib/fees.ts";

test("typed prices become cents, and silly ones are refused", () => {
  assert.equal(priceToMinor("350"), 35000);
  assert.equal(priceToMinor("1,200"), 120000);
  assert.equal(priceToMinor("KSh 450"), 45000);
  assert.equal(priceToMinor("9"), null, "below KSh 10");
  assert.equal(priceToMinor("12.50"), null, "whole shillings only");
  assert.equal(priceToMinor("abc"), null);
  assert.equal(priceToMinor(""), null);
});

test("top-up amounts are whole shillings", () => {
  assert.equal(parseShillings("100"), 100);
  assert.equal(parseShillings("1,000"), 1000);
  assert.equal(parseShillings("KES50"), 50);
  assert.equal(parseShillings("10.5"), null);
  assert.equal(parseShillings("-20"), null);
});

test("the countdown shows minutes and seconds, never below zero", () => {
  const now = Date.parse("2026-12-04T10:00:00Z");
  assert.equal(countdown("2026-12-04T10:07:05Z", now), "7:05");
  assert.equal(countdown("2026-12-04T09:59:00Z", now), "0:00");
});

test("fee errors are recognised from the database hint", () => {
  assert.equal(feeProblem({ hint: "own_short" }), "own_short");
  assert.equal(feeProblem({ hint: "other_short" }), "other_short");
  assert.equal(feeProblem({ hint: "something else" }), null);
  assert.equal(feeProblem(null), null);
});

test("a restricted account is recognised from the database hint or message, and only while it lasts", async () => {
  const { isRestricted, restrictedNow } = await import("../apps/mobile/src/lib/fees.ts");
  assert.equal(isRestricted({ hint: "restricted", message: "x" }), true);
  assert.equal(isRestricted({ message: "Your account is restricted at the moment. See Account > Account standing" }), true);
  assert.equal(isRestricted("This account is restricted at the moment, so this trip can't go ahead"), true);
  assert.equal(isRestricted({ hint: "own_short", message: "Top up your wallet" }), false);
  assert.equal(isRestricted(null), false);
  const now = Date.parse("2026-12-04T12:00:00Z");
  assert.equal(restrictedNow({ case_status: "restricted", restricted_until: "2026-12-05T12:00:00Z" }, now), true);
  assert.equal(restrictedNow({ case_status: "restricted", restricted_until: "2026-12-04T11:59:00Z" }, now), false, "ended");
  assert.equal(restrictedNow({ case_status: "lifted", restricted_until: "2026-12-05T12:00:00Z" }, now), false);
  assert.equal(restrictedNow({ case_status: "open", restricted_until: null }, now), false, "under review is not restricted");
  assert.equal(restrictedNow(null, now), false);
});
