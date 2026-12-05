import { test } from "node:test";
import assert from "node:assert/strict";
import {
  dayLabel, displayPlate, distanceM, filterPlaces, formatKenyaDateTime, formatMoney, isKenyanPlate, kenyaDateTime,
  kenyaDay, mergePlaces, newRequestKey, normalisePlate, parseMoney, parseTime, routeCoordinates, routeLengthM, upcomingDays,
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
  assert.ok(isKenyanPlate("KMFA 123B"), "motorbike");
  assert.ok(!isKenyanPlate("KMFA 123"), "motorbike plates end in a letter");
  assert.equal(displayPlate("kmfa123b"), "KMFA 123B");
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

test("search windows follow the part of the day in Kenya time and never start in the past", async () => {
  const { searchWindow } = await import("../apps/mobile/src/lib/rides.ts");
  const morning = searchWindow("2026-12-08", "morning", new Date("2026-12-01T00:00:00Z"))!;
  assert.equal(morning.earliest.toISOString(), "2026-12-08T02:00:00.000Z");
  assert.equal(morning.latest.toISOString(), "2026-12-08T09:00:00.000Z");
  const now = new Date("2026-12-08T06:00:00Z"); // 09:00 in Nairobi
  assert.equal(searchWindow("2026-12-08", "morning", now)!.earliest.toISOString(), now.toISOString());
  assert.equal(searchWindow("2026-12-08", "morning", new Date("2026-12-08T10:00:00Z")), null, "morning is over");
});

test("results can be re-sorted by price or time", async () => {
  const { sortMatches } = await import("../apps/mobile/src/lib/rides.ts");
  const rows = [
    { id: "a", score: "0.9", price_per_seat_minor: 50000, pickup_eta: "2026-12-08T06:00:00Z" },
    { id: "b", score: "0.7", price_per_seat_minor: 30000, pickup_eta: "2026-12-08T05:00:00Z" },
    { id: "c", score: "0.8", price_per_seat_minor: 30000, pickup_eta: "2026-12-08T07:00:00Z" },
  ];
  assert.deepEqual(sortMatches(rows, "best").map((r) => r.id), ["a", "c", "b"]);
  assert.deepEqual(sortMatches(rows, "cheapest").map((r) => r.id), ["c", "b", "a"], "same price: better match first");
  assert.deepEqual(sortMatches(rows, "earliest").map((r) => r.id), ["b", "a", "c"]);
  assert.deepEqual(rows.map((r) => r.id), ["a", "b", "c"], "the original list is untouched");
});

test("distances read naturally", async () => {
  const { formatDistance } = await import("../apps/mobile/src/lib/rides.ts");
  assert.equal(formatDistance(12), "50 m");
  assert.equal(formatDistance(337), "350 m");
  assert.equal(formatDistance(2420), "2.4 km");
  assert.equal(formatDistance(14800), "15 km");
});

test("place suggestions keep the main towns first and add server matches without repeats", () => {
  const p = (id: string, name: string, region: string) => ({ id, name, region });
  const local = [p("a", "Nakuru", "Nakuru")];
  const remote = [p("x", "Nakuru", "Nakuru"), p("y", "Eldama Ravine", "Baringo"), p("a", "Nakuru", "Nakuru"), p("z", "Kabimoi", "Baringo")];
  assert.deepEqual(mergePlaces(local, remote, 8).map((x) => x.id), ["a", "y", "z"]);
  assert.deepEqual(mergePlaces(local, remote, 2).map((x) => x.id), ["a", "y"]);
});

test("a whole place travels between screens, so small towns found by search are not lost", async () => {
  const { placeParam, placeFromParam } = await import("../apps/mobile/src/lib/rides.ts");
  const eldama = { id: "g-180", name: "Eldama Ravine", region: "Baringo", kind: "town" as const, lat: 0.0517, lng: 35.7262 };
  assert.deepEqual(placeFromParam(placeParam(eldama), []), eldama);
  const nairobi = { id: "nbi", name: "Nairobi", region: "Nairobi", kind: "town" as const, lat: -1.28, lng: 36.82 };
  assert.deepEqual(placeFromParam("nbi", [nairobi]), nairobi, "older links that pass only an id still work");
  assert.equal(placeFromParam("{not json", [nairobi]), null);
  assert.equal(placeFromParam('{"id":"x","name":"X"}', []), null, "no coordinates, no place");
  assert.equal(placeFromParam(undefined, [nairobi]), null);
});

test("headings read as compass points, and the map summary counts free, moving and busy drivers", async () => {
  const { compass, summariseDrivers } = await import("../apps/mobile/src/lib/ondemand.ts");
  assert.deepEqual([0, 44, 46, 90, 180, 270, 337, 359, -45].map(compass), ["n", "ne", "ne", "e", "s", "w", "nw", "n", "nw"]);
  const d = (moving: boolean, busy: boolean) => ({ vehicle_class: "motorbike" as const, lat: 0, lng: 0, heading_deg: 0, speed_kmh: 0, moving, busy, seen_s: 5, distance_m: 100 });
  assert.deepEqual(summariseDrivers([d(true, false), d(false, false), d(true, true)]), { total: 3, free: 2, moving: 2, busy: 1 });
});

test("a dropped pin uses the typed name, else the street, else a fallback, and survives the trip between screens", async () => {
  const { pinnedPlace, placeParam, placeFromParam } = await import("../apps/mobile/src/lib/rides.ts");
  const at = { lat: 0.5143217, lng: 35.2697891 };
  const named = pinnedPlace(at, "  Green gate opposite Naivas ", { name: "Uganda Road", area: "Eldoret, Uasin Gishu" }, "Pinned location");
  assert.deepEqual(named, { id: "pin-0.51432,35.26979", name: "Green gate opposite Naivas", region: "Eldoret, Uasin Gishu", kind: "landmark", lat: at.lat, lng: at.lng });
  assert.equal(pinnedPlace(at, "", { name: "Uganda Road", area: null }, "Pinned location").name, "Uganda Road");
  const bare = pinnedPlace(at, " ", { name: null, area: null }, "Pinned location");
  assert.equal(bare.name, "Pinned location");
  assert.equal(bare.region, "0.51432, 35.26979");
  assert.equal(pinnedPlace(at, "x".repeat(150), { name: null, area: null }, "P").name.length, 100, "fits the 120-character limit on rides");
  assert.deepEqual(placeFromParam(placeParam(named), []), named);
});

test("'right now' looks from 20 minutes ago to 3 hours ahead, whatever the day", async () => {
  const { searchWindow } = await import("../apps/mobile/src/lib/rides.ts");
  const now = new Date("2026-12-05T06:00:00Z");
  const w = searchWindow("2026-12-05", "now", now)!;
  assert.equal(w.earliest.toISOString(), "2026-12-05T05:40:00.000Z");
  assert.equal(w.latest.toISOString(), "2026-12-05T09:00:00.000Z");
  assert.ok(searchWindow("2026-12-01", "now", now), "never 'over', even with an old day in the link");
  assert.equal(searchWindow("2026-12-05", "morning", new Date("2026-12-05T10:00:00Z")), null, "other slots unchanged: 13:00 EAT, morning is over");
});
