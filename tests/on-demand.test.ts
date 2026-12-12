import { describe, test, before } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createAuthUser, freshDb, makeOwner } from "./helpers/db.ts";
import { approve, one, rows } from "./helpers/rides.ts";

// Around Nairobi, as [lat, lng].
const WESTLANDS = { name: "Westlands", lat: -1.2676, lng: 36.8108 };
const KILIMANI = { name: "Kilimani", lat: -1.2921, lng: 36.7856 };   // about 4 km from Westlands
const CBD = { name: "Nairobi CBD", lat: -1.2864, lng: 36.8172 };      // about 2 km from Westlands
const RUAKA = { lat: -1.2063, lng: 36.7795 };                         // about 7.6 km from Westlands
const THIKA = { lat: -1.0333, lng: 37.0693 };

type Quote = { vehicle_class: string; fare_minor: number; distance_m: number; duration_s: number; night: boolean; drivers_nearby: number };
type Open = { ride_id: string; pickup_distance_m: number; fare_minor: number; passenger_name: string };

async function vehicle(db: PGlite, owner: string, category: string, seats: number, plate: string) {
  return asUser(db, owner, async () => (await one<{ id: string }>(db,
    `insert into public.vehicles (owner_id, category, make, model, colour, plate, seats)
     values ($1, $2, 'Bajaj', 'Boxer', 'Red', $3, $4) returning id`, [owner, category, plate, seats])).id);
}
const online = (db: PGlite, driver: string, v: string, at: { lat: number; lng: number }, name: string | null = null) =>
  asUser(db, driver, () => db.query(`select public.go_online($1, $2, $3, $4)`, [v, at.lat, at.lng, name]));
const requestRide = (db: PGlite, user: string, cls: string, from = WESTLANDS, to = KILIMANI, key = `k-${user}-${Math.random()}`) =>
  asUser(db, user, async () => (await one<{ id: string }>(db,
    `select public.request_ride($1, $2, $3, $4, 'Outside Sarit Centre', $5, $6, $7, $8) id`,
    [cls, from.name, from.lat, from.lng, to.name, to.lat, to.lng, key])).id);
const openFor = (db: PGlite, driver: string) => asUser(db, driver, () => rows<Open>(db, `select * from public.open_ride_requests()`));
const status = async (db: PGlite, ride: string) => (await one<{ status: string }>(db, `select status from public.rides where id = $1`, [ride])).status;
const kinds = (db: PGlite, user: string) =>
  asUser(db, user, async () => (await rows<{ kind: string }>(db, `select kind from public.notifications order by created_at`)).map((n) => n.kind));

describe("on-demand rides", () => {
  let db: PGlite;
  let owner: string, boda: string, boda2: string, taxi: string, tuktuk: string, amina: string, brian: string, unverified: string;
  let bodaBike: string, boda2Bike: string, taxiCar: string, tuk: string, unverifiedBike: string;

  before(async () => {
    db = await freshDb();
    owner = await createAuthUser(db, { name: "Owner", email: "owner@example.com" });
    boda = await createAuthUser(db, { name: "Kamau", phone: "254711000010" });
    boda2 = await createAuthUser(db, { name: "Omondi", phone: "254711000011" });
    taxi = await createAuthUser(db, { name: "Wanjiru", phone: "254711000012" });
    tuktuk = await createAuthUser(db, { name: "Hassan", phone: "254711000013" });
    amina = await createAuthUser(db, { name: "Amina", phone: "254711000002" });
    brian = await createAuthUser(db, { name: "Brian", phone: "254711000003" });
    unverified = await createAuthUser(db, { name: "Newbie", phone: "254711000014" });
    await makeOwner(db, owner);
    for (const d of [boda, boda2, taxi, tuktuk]) {
      await approve(db, owner, d, "identity");
      await approve(db, owner, d, "drive_commercial_passengers");
    }
    bodaBike = await vehicle(db, boda, "motorbike", 1, "kmfa 123b");
    boda2Bike = await vehicle(db, boda2, "motorbike", 1, "kmfb 456c");
    taxiCar = await vehicle(db, taxi, "saloon", 4, "kdc 789d");
    tuk = await vehicle(db, tuktuk, "tuktuk", 3, "ktwa 111e");
    unverifiedBike = await vehicle(db, unverified, "motorbike", 1, "kmfc 222f");
  });

  test("motorbikes carry one passenger and tuk-tuks at most three", async () => {
    await assert.rejects(vehicle(db, boda, "motorbike", 2, "kmfz 999z"), /vehicles_class_seats/);
    await assert.rejects(vehicle(db, tuktuk, "tuktuk", 4, "ktwz 999z"), /vehicles_class_seats/);
  });

  test("fares are fixed up front per vehicle type, rounded to 10 shillings, with a minimum", async () => {
    await online(db, boda, bodaBike, CBD);
    const q = await asUser(db, amina, () => rows<Quote>(db, `select * from public.quote_ride($1, $2, $3, $4)`,
      [WESTLANDS.lat, WESTLANDS.lng, KILIMANI.lat, KILIMANI.lng]));
    assert.deepEqual(q.map((x) => x.vehicle_class), ["motorbike", "tuktuk", "car"]);
    for (const x of q) assert.equal(x.fare_minor % 1000, 0, `${x.vehicle_class} fare is whole tens of shillings`);
    const [bike, tuk, car] = q;
    assert.ok(bike.fare_minor < tuk.fare_minor && tuk.fare_minor < car.fare_minor, "boda is cheapest, car dearest");
    assert.ok(bike.distance_m > 4000 && bike.distance_m < 6500, `road distance ${bike.distance_m}`);
    assert.equal(bike.drivers_nearby, 1);
    assert.equal(car.drivers_nearby, 0);

    // The same trip at 23:00 Nairobi time costs 20% more (before rounding).
    const day = await one<{ fare_minor: number; night: boolean }>(db,
      `select q.* from public.fare_rules f, public.ride_fare(f, 3500, '2026-12-04T09:00:00Z') q where f.vehicle_class = 'car'`);
    const night = await one<{ fare_minor: number; night: boolean }>(db,
      `select q.* from public.fare_rules f, public.ride_fare(f, 3500, '2026-12-04T20:00:00Z') q where f.vehicle_class = 'car'`);
    assert.equal(day.night, false);
    assert.equal(night.night, true);
    assert.ok(Math.abs(night.fare_minor - day.fare_minor * 1.2) <= 1000);
    const short = await one<{ fare_minor: number }>(db,
      `select q.* from public.fare_rules f, public.ride_fare(f, 400, '2026-12-04T09:00:00Z') q where f.vehicle_class = 'car'`);
    assert.equal(short.fare_minor, 10000, "a very short car trip costs the KES 100 minimum");
  });

  test("only verified drivers can go online, with their own active vehicle", async () => {
    await assert.rejects(online(db, unverified, unverifiedBike, CBD), /checks for carrying paying passengers/);
    await assert.rejects(online(db, boda2, bodaBike, CBD), /Vehicle not found/);
    const s = await asUser(db, boda, () => one<{ online: boolean; vehicle_class: string; can_drive: boolean }>(
      db, `select online, vehicle_class, can_drive from public.my_driver_status()`));
    assert.deepEqual(s, { online: true, vehicle_class: "motorbike", can_drive: true });
    const n = await asUser(db, unverified, () => one<{ online: boolean; can_drive: boolean }>(db, `select online, can_drive from public.my_driver_status()`));
    assert.deepEqual(n, { online: false, can_drive: false });
  });

  test("a request reaches nearby drivers of that type only, and the first to accept gets it", async () => {
    await online(db, boda2, boda2Bike, RUAKA);       // 7.6 km away: outside the first 3 km circle
    await online(db, taxi, taxiCar, WESTLANDS);      // right there, but a car
    const ride = await requestRide(db, amina, "motorbike");
    assert.equal(await status(db, ride), "searching");

    const near = await openFor(db, boda);
    assert.deepEqual(near.map((r) => r.ride_id), [ride]);
    assert.ok(near[0].pickup_distance_m > 1500 && near[0].pickup_distance_m < 2500);
    assert.equal(near[0].passenger_name, "Amina");
    assert.equal((await openFor(db, boda2)).length, 0, "too far for now");
    assert.equal((await openFor(db, taxi)).length, 0, "wrong vehicle type");
    assert.ok((await kinds(db, boda)).includes("ride_requested"));
    assert.ok((await kinds(db, boda2)).includes("ride_requested"), "within the widest circle, so told about it");
    assert.ok(!(await kinds(db, taxi)).includes("ride_requested"));

    // After two minutes of waiting the circle has widened to reach Ruaka.
    await db.query(`update public.rides set search_started_at = now() - interval '2 minutes 5 seconds' where id = $1`, [ride]);
    assert.deepEqual((await openFor(db, boda2)).map((r) => r.ride_id), [ride]);

    await asUser(db, boda2, () => db.query(`select public.accept_ride($1)`, [ride]));
    await assert.rejects(asUser(db, boda, () => db.query(`select public.accept_ride($1)`, [ride])), /already been taken/);
    assert.equal(await status(db, ride), "accepted");
    assert.equal((await openFor(db, boda)).length, 0);
    assert.ok((await kinds(db, amina)).includes("ride_accepted"));
    await assert.rejects(asUser(db, boda2, () => db.query(`select public.go_online($1, $2, $3)`, [boda2Bike, CBD.lat, CBD.lng]))
      .then(() => asUser(db, boda2, () => db.query(`select public.accept_ride($1)`, [ride]))), /already been taken|current ride/);
  });

  test("each side sees the other's phone and the plate only after accepting", async () => {
    const ride = (await one<{ id: string }>(db, `select id from public.rides where passenger_id = $1 and status = 'accepted'`, [amina])).id;
    const mine = await asUser(db, amina, () => one<Record<string, unknown>>(db, `select * from public.ride_details($1)`, [ride]));
    assert.equal(mine.my_role, "passenger");
    assert.equal(mine.driver_name, "Omondi");
    assert.equal(mine.driver_phone, "254711000011");
    assert.equal(mine.plate, "KMFB456C");
    assert.ok(typeof mine.driver_distance_m === "number");
    const theirs = await asUser(db, boda2, () => one<Record<string, unknown>>(db, `select * from public.ride_details($1)`, [ride]));
    assert.equal(theirs.my_role, "driver");
    assert.equal(theirs.passenger_phone, "254711000002");
    assert.equal(theirs.pickup_note, "Outside Sarit Centre");
    assert.equal((await asUser(db, brian, () => rows(db, `select * from public.ride_details($1)`, [ride]))).length, 0);
    await asUser(db, brian, async () => {
      assert.equal((await rows(db, `select id from public.rides`)).length, 0);
      assert.equal((await rows(db, `select driver_id from public.driver_status`)).length, 0, "drivers' locations are private");
    });

    const searching = await requestRide(db, brian, "tuktuk");
    const early = await asUser(db, brian, () => one<{ driver_phone: string | null; plate: string | null }>(
      db, `select driver_phone, plate from public.ride_details($1)`, [searching]));
    assert.deepEqual(early, { driver_phone: null, plate: null });
    await asUser(db, brian, () => db.query(`select public.cancel_ride($1)`, [searching]));
    assert.equal(await status(db, searching), "cancelled_by_passenger");
  });

  test("the driver moves the ride along to completion, and both can rate it", async () => {
    const ride = (await one<{ id: string }>(db, `select id from public.rides where passenger_id = $1 and status = 'accepted'`, [amina])).id;
    await assert.rejects(asUser(db, boda2, () => db.query(`select public.advance_ride($1, 'completed')`, [ride])), /cannot move/);
    await assert.rejects(asUser(db, amina, () => db.query(`select public.advance_ride($1, 'arrived')`, [ride])), /Ride not found/);
    await asUser(db, boda2, () => db.query(`select public.advance_ride($1, 'arrived')`, [ride]));
    assert.ok((await kinds(db, amina)).includes("ride_arrived"));
    await asUser(db, boda2, () => db.query(`select public.advance_ride($1, 'in_progress')`, [ride]));
    await assert.rejects(asUser(db, amina, () => db.query(`select public.cancel_ride($1)`, [ride])), /no longer be cancelled/);
    await assert.rejects(asUser(db, amina, () => db.query(`select public.rate_ride($1, 5)`, [ride])), /once it is completed/);
    await asUser(db, boda2, () => db.query(`select public.advance_ride($1, 'completed')`, [ride]));
    assert.equal(await status(db, ride), "completed");
    assert.ok((await kinds(db, amina)).includes("ride_completed"));
    assert.equal((await asUser(db, boda2, () => one<{ current_ride: string | null }>(db, `select current_ride from public.my_driver_status()`))).current_ride, null,
      "the driver is free for the next request");

    const due = await asUser(db, amina, () => rows<{ ride_id: string; my_role: string }>(db, `select * from public.rides_to_rate()`));
    assert.deepEqual(due.map((x) => [x.ride_id, x.my_role]), [[ride, "passenger"]], "the ride waits to be rated");
    await asUser(db, amina, () => db.query(`select public.rate_ride($1, 5, 'Safe rider, had a helmet for me')`, [ride]));
    assert.equal((await asUser(db, amina, () => rows(db, `select * from public.rides_to_rate()`))).length, 0, "and leaves the list once rated");
    await asUser(db, boda2, () => db.query(`select public.rate_ride($1, 4)`, [ride]));
    await assert.rejects(asUser(db, amina, () => db.query(`select public.rate_ride($1, 1)`, [ride])), /already rated/);
    const r = await asUser(db, brian, () => one<{ ratings: number }>(db, `select * from public.user_rating($1)`, [boda2]));
    assert.equal(r.ratings, 1);
  });

  test("a driver who cancels hands the request back to other drivers", async () => {
    const ride = await requestRide(db, brian, "motorbike", CBD, KILIMANI);
    await asUser(db, boda, () => db.query(`select public.accept_ride($1)`, [ride]));
    const back = await asUser(db, boda, () => one<{ s: string }>(db, `select public.cancel_ride($1, 'Puncture') s`, [ride]));
    assert.equal(back.s, "searching");
    const r = await one<{ status: string; driver_id: string | null }>(db, `select status, driver_id from public.rides where id = $1`, [ride]);
    assert.deepEqual(r, { status: "searching", driver_id: null });
    assert.ok((await kinds(db, brian)).includes("ride_driver_cancelled"));
    assert.deepEqual((await openFor(db, boda2)).map((x) => x.ride_id), [ride], "offered again");
    await asUser(db, boda2, () => db.query(`select public.accept_ride($1)`, [ride]));
    await asUser(db, brian, () => db.query(`select public.cancel_ride($1, 'Found a matatu')`, [ride]));
    assert.ok((await kinds(db, boda2)).includes("ride_cancelled_by_passenger"));
    const audit = await rows<{ action: string }>(db, `select action from public.audit_log where entity = 'rides'`);
    assert.deepEqual(audit.map((a) => a.action), ["ride.driver_cancelled"]);
  });

  test("if nobody accepts within 3 minutes the request ends with no driver", async () => {
    await online(db, tuktuk, tuk, THIKA);  // far away
    const ride = await requestRide(db, amina, "tuktuk");
    assert.equal((await openFor(db, tuktuk)).length, 0);
    await db.query(`update public.rides set search_expires_at = now() - interval '1 second' where id = $1`, [ride]);
    const d = await asUser(db, amina, () => one<{ status: string }>(db, `select status from public.ride_details($1)`, [ride]));
    assert.equal(d.status, "no_driver");
    const again = await requestRide(db, amina, "car");
    assert.ok(again, "the passenger can try another type straight away");
    await assert.rejects(requestRide(db, amina, "motorbike"), /already have a ride/);
    await asUser(db, amina, () => db.query(`select public.cancel_ride($1)`, [again]));
  });

  test("requests are idempotent and sensible", async () => {
    const a = await requestRide(db, brian, "car", WESTLANDS, KILIMANI, "same-key-123");
    const b = await requestRide(db, brian, "car", WESTLANDS, KILIMANI, "same-key-123");
    assert.equal(a, b, "a retried request does not book twice");
    await asUser(db, brian, () => db.query(`select public.cancel_ride($1)`, [a]));
    await assert.rejects(requestRide(db, brian, "car", WESTLANDS, { ...WESTLANDS, name: "Next door" }), /too close/);
    await assert.rejects(requestRide(db, brian, "car", WESTLANDS, { name: "Mombasa", lat: -4.0435, lng: 39.6682 }), /over 150 km/);
  });

  test("going offline stops requests; online lapses after 12 hours", async () => {
    await asUser(db, boda, () => db.query(`select public.go_offline()`));
    const ride = await requestRide(db, amina, "motorbike", CBD, KILIMANI);
    assert.equal((await openFor(db, boda)).length, 0);
    await db.query(`update public.driver_status set online_until = now() - interval '1 minute' where driver_id = $1`, [boda2]);
    assert.equal((await openFor(db, boda2)).length, 0);
    await assert.rejects(asUser(db, boda2, () => db.query(`select public.accept_ride($1)`, [ride])), /Go online/);
    await asUser(db, amina, () => db.query(`select public.cancel_ride($1)`, [ride]));
  });

  test("SOS on a ride reaches the safety team with the ride's details", async () => {
    await online(db, boda, bodaBike, CBD);
    const ride = await requestRide(db, brian, "motorbike", CBD, KILIMANI);
    await asUser(db, boda, () => db.query(`select public.accept_ride($1)`, [ride]));
    const id = await asUser(db, brian, () => one<{ id: string }>(db, `select public.raise_ride_sos($1, -1.29, 36.80) id`, [ride]));
    const open = await asUser(db, owner, () => rows<{ id: string; role: string; plate: string; driver_name: string; origin_name: string }>(
      db, `select * from public.open_sos_alerts()`));
    assert.deepEqual(open.map((a) => [a.id, a.role, a.plate, a.driver_name, a.origin_name]), [[id.id, "passenger", "KMFA123B", "Kamau", "Nairobi CBD"]]);
    assert.ok(!(await kinds(db, boda)).includes("sos_raised"), "the driver is not told");
    await assert.rejects(asUser(db, amina, () => db.query(`select public.raise_ride_sos($1)`, [ride])), /Ride not found/);
  });

  test("only the owner and administrators change fares, and each change is audited", async () => {
    await assert.rejects(asUser(db, boda, () => db.query(`select public.set_fare_rule('KE', 'motorbike', 6000, 2500, 200, 10000, 20, true)`)),
      /Only the platform owner/);
    await assert.rejects(asUser(db, owner, () => db.query(`select public.set_fare_rule('KE', 'motorbike', 6000, 2500, 200, 10000, 20, true)`), "aal1"),
      /Only the platform owner/, "needs two-factor sign-in");
    await asUser(db, owner, () => db.query(`select public.set_fare_rule('KE', 'motorbike', 6000, 2500, 200, 10000, 20, true)`));
    assert.equal((await one<{ base_minor: number }>(db, `select base_minor from public.fare_rules where vehicle_class = 'motorbike'`)).base_minor, 6000);
    const a = await one<{ details: { before: { base_minor: number }; after: { base_minor: number } } }>(db,
      `select details from public.audit_log where action = 'fares.changed'`);
    assert.equal(a.details.before.base_minor, 3000);
    assert.equal(a.details.after.base_minor, 6000);
    await asUser(db, owner, () => db.query(`select public.set_fare_rule('KE', 'tuktuk', 7000, 3000, 300, 15000, 20, false)`));
    const q = await asUser(db, amina, () => rows<Quote>(db, `select * from public.quote_ride($1, $2, $3, $4)`,
      [WESTLANDS.lat, WESTLANDS.lng, KILIMANI.lat, KILIMANI.lng]));
    assert.deepEqual(q.map((x) => x.vehicle_class), ["motorbike", "car"], "a switched-off type is not offered");
    await assert.rejects(requestRide(db, amina, "tuktuk"), /not available/);
  });
});
