import { test } from "node:test";
import assert from "node:assert/strict";
import {
  dayLabel, displayPlate, distanceM, filterPlaces, formatKenyaDateTime, formatMoney, isKenyanPlate, kenyaDateTime,
  kenyaDay, newRequestKey, normalisePlate, parseMoney, parseTime, routeCoordinates, routeLengthM, upcomingDays,
} from "../apps/mobile/src/lib/rides.ts";

test("money is shown in shillings from cents", () => {
  assert.equal(formatMoney(20000), "KES 200");
  assert.equal(formatMoney(125000), "KES 1,250");
  assert.equal(formatMoney(125050), "KES 1,250.50");
  assert.equal(formatMoney(100000000), "KES 1,000,000");
});

test("typed amounts become cents, and anything else is refused", () => {
  assert.equal(parseMoney("250"), 25000);
  assert.equal(parseMoney("KES 1,250"), 125000);
  assert.equal(parseMoney("1250.5"), 125050);
  assert.equal(parseMoney("Ksh 80"), 8000);
  for (const bad of ["", "abc", "12.345", "-5", "1e3"]) assert.equal(parseMoney(bad), null, bad);
});

test("times are read in the forms people type them", () => {
  assert.equal(parseTime("7:30"), "07:30");
  assert.equal(parseTime("0730"), "07:30");
  assert.equal(parseTime("730"), "07:30");
  assert.equal(parseTime("19.05"), "19:05");
  for (const bad of ["24:00", "7:60", "7", "seven"]) assert.equal(parseTime(bad), null, bad);
});

test("Kenyan times are exact instants three hours ahead of UTC", () => {
  assert.equal(kenyaDateTime("2026-12-08", "07:30").toISOString(), "2026-12-08T04:30:00.000Z");
  // 22:30 UTC is already the next day in Nairobi.
  assert.equal(kenyaDay(new Date("2026-12-07T22:30:00Z")), "2026-12-08");
  assert.deepEqual(upcomingDays(new Date("2026-12-07T22:30:00Z"), 3), ["2026-12-08", "2026-12-09", "2026-12-10"]);
  assert.equal(dayLabel("2026-12-08"), "Tue 8 Dec");
  assert.equal(dayLabel("2026-12-08", "sw"), "Jnn 8 Des");
  assert.equal(formatKenyaDateTime("2026-12-08T04:30:00Z"), "Tue 8 Dec, 07:30");
});

test("distances and routes", () => {
  const cbd = { lat: -1.2864, lng: 36.8172 };
  const thika = { lat: -1.0333, lng: 37.0693 };
  const d = distanceM(cbd, thika);
  assert.ok(d > 39000 && d < 40500, `${d}`);
  const via = { lat: -1.2180, lng: 36.888 };
  assert.ok(routeLengthM([cbd, via, thika]) > d, "a route through a stop is at least as long");
  assert.deepEqual(routeCoordinates([cbd, thika]), [[36.8172, -1.2864], [37.0693, -1.0333]], "longitude first");
});

test("plates", () => {
  assert.equal(normalisePlate("kda 123a"), "KDA123A");
  assert.ok(isKenyanPlate("KDA 123A"));
  assert.ok(isKenyanPlate("kbz456"));
  assert.ok(!isKenyanPlate("GK 123A"), "government plates are not private cars");
  assert.ok(!isKenyanPlate("KDA 12"));
  assert.equal(displayPlate("KDA123A"), "KDA 123A");
});

test("place search finds by start of any word, then anywhere, keeping the given order", () => {
  const places = [
    { name: "Nairobi CBD", region: "Nairobi" }, { name: "Nakuru", region: "Nakuru" },
    { name: "JKIA (airport)", region: "Nairobi" }, { name: "Ukunda (Diani)", region: "Kwale" },
    { name: "Murang'a", region: "Murang'a" }, { name: "Kisumu", region: "Kisumu" },
  ];
  assert.deepEqual(filterPlaces(places, "na").map((p) => p.name), ["Nairobi CBD", "Nakuru", "JKIA (airport)"], "name matches before county matches");
  assert.deepEqual(filterPlaces(places, "diani").map((p) => p.name), ["Ukunda (Diani)"]);
  assert.deepEqual(filterPlaces(places, "airport").map((p) => p.name), ["JKIA (airport)"]);
  assert.deepEqual(filterPlaces(places, "sumu").map((p) => p.name), ["Kisumu"]);
  assert.equal(filterPlaces(places, "", 2).length, 2);
});

test("request keys are long enough for the database and differ each time", () => {
  const a = newRequestKey();
  assert.match(a, /^req-[a-z0-9]{24}$/);
  assert.notEqual(a, newRequestKey());
});
