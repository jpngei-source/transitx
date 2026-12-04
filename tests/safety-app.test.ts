import { test } from "node:test";
import assert from "node:assert/strict";
import { EMERGENCY_NUMBERS, sharedTripLink, smsUrl, tripText } from "../apps/mobile/src/lib/safety.ts";
import { displayPlate } from "../apps/mobile/src/lib/rides.ts";
import { en } from "../apps/mobile/src/i18n/en.ts";
import { sw } from "../apps/mobile/src/i18n/sw.ts";

const TOKEN = "a".repeat(64);

test("Kenya's emergency numbers are 999 and 112", () => {
  assert.deepEqual([...EMERGENCY_NUMBERS], ["999", "112"]);
});

test("a shared-trip link needs a secure website address and a well-formed token", () => {
  assert.equal(sharedTripLink(TOKEN, "https://transitx.co.ke/"), `https://transitx.co.ke/trip/${TOKEN}`);
  assert.equal(sharedTripLink(TOKEN, ""), null, "no website yet, so no link");
  assert.equal(sharedTripLink(TOKEN, "http://transitx.co.ke"), null, "never over plain http");
  assert.equal(sharedTripLink("../../admin", "https://transitx.co.ke"), null);
});

test("an SOS text goes to every contact, in the form each phone expects", () => {
  const body = "Help & call me";
  assert.equal(smsUrl(["254722000001", "254722000002"], body, "android"),
    "sms:+254722000001,+254722000002?body=Help%20%26%20call%20me");
  assert.equal(smsUrl(["254722000001"], body, "ios"), "sms:+254722000001&body=Help%20%26%20call%20me");
});

test("trip texts carry route, time, driver and car, and the plate only when known", () => {
  const j = { origin_name: "Nairobi CBD", destination_name: "Thika", driver_name: "Otieno", vehicle: "Silver Toyota Axio", plate: "KDA123A" };
  const x = tripText(j, "Fri 5 Dec, 07:00", null, displayPlate);
  assert.equal(x.car, "Silver Toyota Axio, KDA 123A");
  assert.equal(tripText({ ...j, plate: null }, "", null).car, "Silver Toyota Axio");
  const text = en.safety.sosText(x);
  assert.match(text, /Nairobi CBD → Thika/);
  assert.match(text, /Otieno/);
  assert.doesNotMatch(text, /Follow the trip/, "no link line without a link");
  assert.match(en.safety.shareText({ ...x, link: `https://transitx.co.ke/trip/${TOKEN}` }), /Follow the trip: https:/);
  assert.match(sw.safety.sosText(x), /Nahitaji msaada/);
});

test("new notices read naturally in both languages", () => {
  assert.equal(en.inbox.kinds.trip_completed({ to: "driver", passengers: 2 }), "Journey finished. Rate your 2 passengers.");
  assert.equal(en.inbox.kinds.trip_completed({ to: "passenger", dropoff: "Juja stage", driver_name: "Otieno" }),
    "You've arrived at Juja stage. How was the ride with Otieno?");
  assert.equal(en.inbox.kinds.sos_raised({ name: "Amina", role: "passenger", phone: "254711000002" }),
    "SOS from Amina, a passenger (0711000002). Call them now.");
  assert.match(sw.inbox.kinds.trip_started({ dropoff: "Juja" }), /Safari yako kwenda Juja imeanza/);
});
