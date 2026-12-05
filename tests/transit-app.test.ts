import { test } from "node:test";
import assert from "node:assert/strict";
import { kenyaTime, stageFare, stagesProblem, walkText, wholeNumber } from "../apps/mobile/src/lib/transit.ts";

test("stage fares match the database rule: the difference, never below the shortest hop", () => {
  const stops = [0, 5000, 8000, 10000].map((fare_minor) => ({ fare_minor }));
  assert.equal(stageFare(stops, 0, 3, 5000), 10000);
  assert.equal(stageFare(stops, 1, 2, 5000), 5000, "KSh 30 by the board, KSh 50 floor");
  assert.equal(stageFare(stops, 0, 2, 5000), 8000);
  assert.equal(stageFare(stops, 2, 1, 5000), null, "no fare backwards");
  assert.equal(stageFare(stops, 0, 9, 5000), null);
});

test("a route's stages are checked before saving", () => {
  const ok = [{ minutes: 0, fare: 0, named: true }, { minutes: 20, fare: 50, named: true }, { minutes: 55, fare: 100, named: true }];
  assert.equal(stagesProblem(ok, 50), false);
  assert.equal(stagesProblem(ok.slice(0, 1), 50), true, "needs two stages");
  assert.equal(stagesProblem([ok[0], { ...ok[1], named: false }], 50), true, "every stage needs a place");
  assert.equal(stagesProblem([{ ...ok[0], fare: 10 }, ok[1]], 50), true, "first stage starts at KSh 0");
  assert.equal(stagesProblem([ok[0], ok[2], ok[1]], 50), true, "times and fares can't go down");
  assert.equal(stagesProblem(ok, 150), true, "full fare below the shortest hop");
  assert.equal(stagesProblem(ok, 5), true, "shortest hop at least KSh 10");
  assert.equal(stagesProblem(ok, null), true);
});

test("typed whole numbers", () => {
  assert.equal(wholeNumber("1,200", 20000), 1200);
  assert.equal(wholeNumber("12.5", 100), null);
  assert.equal(wholeNumber("101", 100), null);
  assert.equal(wholeNumber("", 100), null);
});

test("walking distance is mentioned only when it matters, and times are Kenya time", () => {
  assert.equal(walkText(120), null);
  assert.equal(walkText(420), "400 m");
  assert.equal(walkText(2340), "2.3 km");
  assert.equal(kenyaTime("2026-12-05T03:30:00Z"), "06:30");
  assert.equal(kenyaTime("2026-12-04T21:05:00Z"), "00:05");
});

test("booking links show just the site name, so passengers see where they are sent", async () => {
  const { siteName } = await import("../apps/mobile/src/lib/transit.ts");
  assert.equal(siteName("https://www.EasyCoach.co.ke/book?route=1"), "easycoach.co.ke");
  assert.equal(siteName("https://booking.modern-coast.com"), "booking.modern-coast.com");
});
