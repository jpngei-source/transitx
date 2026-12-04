import { describe, test, before } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createAuthUser, freshDb, makeOwner } from "./helpers/db.ts";

// A journey from Nairobi CBD to Thika along Thika Road (about 40 km), as [longitude, latitude].
const THIKA_ROAD = [
  [36.8172, -1.2864], [36.8500, -1.2600], [36.8900, -1.2200], [36.9300, -1.1800],
  [36.9700, -1.1400], [37.0200, -1.0900], [37.0693, -1.0333],
];
const CBD = { lat: -1.2864, lng: 36.8172 };
const THIKA = { lat: -1.0333, lng: 37.0693 };
const ROYSAMBU = { lat: -1.2180, lng: 36.8880 };   // about 0.3 km off the route
const JUJA = { lat: -1.1000, lng: 37.0130 };       // about 0.3 km off the route
const KAREN = { lat: -1.3197, lng: 36.7073 };      // far from the route

const HOUR = 3_600_000;
const tomorrow = new Date(Date.now() + 24 * HOUR);
const iso = (d: Date) => d.toISOString();
const rows = async <T>(db: PGlite, sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
const one = async <T>(db: PGlite, sql: string, params: unknown[] = []) => (await rows<T>(db, sql, params))[0];

/** Submits every mandatory document for a capability and has the reviewer approve it. */
async function approve(db: PGlite, reviewer: string, user: string, capability: string, expiresAt: Date | null = null) {
  const sub = await asUser(db, user, async () => {
    const id = (await one<{ id: string }>(db,
      `insert into public.verification_submissions (user_id, country_code, capability) values ($1, 'KE', $2) returning id`,
      [user, capability])).id;
    const types = await rows<{ document_type: string }>(db,
      `select document_type from public.verification_requirements where country_code = 'KE' and capability = $1 and mandatory`,
      [capability]);
    for (const t of types) {
      await db.query(`insert into public.verification_documents (submission_id, document_type, storage_path) values ($1, $2, $3)`,
        [id, t.document_type, `${user}/${id}/${t.document_type}.jpg`]);
    }
    await db.query(`update public.verification_submissions set status = 'pending' where id = $1`, [id]);
    return id;
  });
  await asUser(db, reviewer, () => db.query(`select public.review_submission($1, true, null, $2)`, [sub, expiresAt]));
  return sub;
}

async function addVehicle(db: PGlite, owner: string, seats = 3, plate = "kda 123a") {
  return asUser(db, owner, async () => (await one<{ id: string }>(db,
    `insert into public.vehicles (owner_id, category, make, model, colour, plate, seats)
     values ($1, 'saloon', 'Toyota', 'Axio', 'Silver', $2, $3) returning id`, [owner, plate, seats])).id);
}

function publish(db: PGlite, driver: string, vehicle: string, o: { departs?: Date; seats?: number; price?: number; route?: unknown } = {}) {
  return asUser(db, driver, async () => (await one<{ id: string }>(db,
    `select public.publish_journey($1, 'Nairobi CBD', $2, $3, 'Thika', $4, $5, $6, $7, $8, null, $9, 'Leaving from Kencom') id`,
    [vehicle, CBD.lat, CBD.lng, THIKA.lat, THIKA.lng, iso(o.departs ?? tomorrow), o.seats ?? 3, o.price ?? 20000,
     o.route === undefined ? JSON.stringify(THIKA_ROAD) : o.route])).id);
}

type Match = { journey_id: string; seats_left: number; score: string; score_breakdown: Record<string, number>;
  pickup_distance_m: number; confidence: string; driver_name: string; vehicle: string };

function search(db: PGlite, user: string, from = ROYSAMBU, to = JUJA, o: { earliest?: Date; latest?: Date; seats?: number } = {}) {
  return asUser(db, user, () => rows<Match>(db,
    `select * from public.search_journeys($1, $2, $3, $4, $5, $6, $7)`,
    [from.lat, from.lng, to.lat, to.lng, iso(o.earliest ?? new Date(tomorrow.getTime() - 2 * HOUR)),
     iso(o.latest ?? new Date(tomorrow.getTime() + 3 * HOUR)), o.seats ?? 1]));
}

function request(db: PGlite, user: string, journey: string, seats = 1, key = `key-${user}-${journey}`) {
  return asUser(db, user, async () => (await one<{ id: string }>(db,
    `select public.request_seats($1, $2, 'Roysambu footbridge', $3, $4, 'Juja stage', $5, $6, $7, 'I have one small bag') id`,
    [journey, seats, ROYSAMBU.lat, ROYSAMBU.lng, JUJA.lat, JUJA.lng, key])).id);
}

const seats = (db: PGlite, journey: string) =>
  one<{ seats_held: number; seats_booked: number }>(db, `select seats_held, seats_booked from public.journeys where id = $1`, [journey]);

describe("ride sharing", () => {
  let db: PGlite;
  let owner: string, driver: string, amina: string, brian: string, chege: string;
  let vehicle: string, journey: string;

  before(async () => {
    db = await freshDb();
    owner = await createAuthUser(db, { name: "Owner", email: "owner@example.com" });
    driver = await createAuthUser(db, { name: "Otieno", phone: "254711000001" });
    amina = await createAuthUser(db, { name: "Amina", phone: "254711000002" });
    brian = await createAuthUser(db, { name: "Brian", phone: "254711000003" });
    chege = await createAuthUser(db, { name: "Chege", phone: "254711000004" });
    await makeOwner(db, owner);
    vehicle = await addVehicle(db, driver);
  });

  test("the place list is readable without signing in and lies within Kenya", async () => {
    await db.exec(`set role anon`);
    try {
      const places = await rows<{ name: string; lat: number; lng: number }>(db, `select name, lat, lng from public.places`);
      assert.ok(places.length >= 70, `${places.length} places`);
      for (const p of places) {
        assert.ok(p.lat > -4.8 && p.lat < 4.7 && p.lng > 33.9 && p.lng < 41.95, `${p.name} is outside Kenya`);
      }
      const thika = places.find((p) => p.name === "Thika")!;
      assert.deepEqual([thika.lat, thika.lng], [THIKA.lat, THIKA.lng]);
      await assert.rejects(db.query(`insert into public.places (country_code, name, region, kind, location)
        values ('KE', 'Fake', 'Nairobi', 'town', 'POINT(36.8 -1.3)')`), /permission denied/);
    } finally {
      await db.exec(`reset role`);
    }
  });

  test("suggested contribution follows distance, with a minimum fare", async () => {
    const short = await one<{ min_minor: number; max_minor: number; suggested_minor: number; currency: string }>(
      db, `select * from public.suggested_contribution(10000)`);
    assert.deepEqual(short, { min_minor: 5000, max_minor: 10000, suggested_minor: 8000, currency: "KES" },
      "10 km: the KES 50 minimum, up to KES 100, suggesting KES 80");
    const long = await one<{ min_minor: number; max_minor: number }>(db, `select * from public.suggested_contribution(47000)`);
    assert.deepEqual([long.min_minor, long.max_minor], [14000, 47000], "47 km: KES 140 to KES 470");
  });

  test("plates are stored in one form and seats are limited to cars", async () => {
    assert.equal((await one<{ plate: string }>(db, `select plate from public.vehicles where id = $1`, [vehicle])).plate, "KDA123A");
    await assert.rejects(addVehicle(db, driver, 14, "KBZ 999Z"), /check constraint/);
  });

  test("an unverified driver cannot offer a ride", async () => {
    await assert.rejects(publish(db, driver, vehicle), /Finish identity and driver verification/);
    await approve(db, owner, driver, "identity");
    await assert.rejects(publish(db, driver, vehicle), /Finish identity and driver verification/, "identity alone is not enough");
    await approve(db, owner, driver, "share_private_journeys");
  });

  test("publishing checks seats, contribution, timing and the route", async () => {
    await assert.rejects(publish(db, driver, vehicle, { seats: 4 }), /3 passenger seats/);
    await assert.rejects(publish(db, driver, vehicle, { price: 100000 }), /between KES 110 and KES 400/);
    await assert.rejects(publish(db, driver, vehicle, { departs: new Date(Date.now() + 10 * 60_000) }), /30 minutes/);
    await assert.rejects(publish(db, driver, vehicle, { route: JSON.stringify([[36.0, -0.5], [36.1, -0.4]]) }), /does not start and end/);
    await assert.rejects(publish(db, amina, vehicle), /Finish identity/, "someone else's vehicle");

    journey = await publish(db, driver, vehicle);
    const j = await one<{ distance_m: number; route_source: string; currency: string; seats_total: number }>(
      db, `select distance_m, route_source, currency, seats_total from public.journeys where id = $1`, [journey]);
    assert.ok(j.distance_m > 35000 && j.distance_m < 45000, `distance ${j.distance_m}`);
    assert.equal(j.route_source, "straight_line", "a route sent by the app is an estimate until a routing service is connected");
    assert.equal(j.currency, "KES");
    const roles = await rows<{ role: string }>(db, `select role from public.user_roles where user_id = $1 order by role`, [driver]);
    assert.ok(roles.some((r) => r.role === "private_driver"));
  });

  test("a driver or vehicle cannot be on two journeys at once", async () => {
    await assert.rejects(publish(db, driver, vehicle, { departs: new Date(tomorrow.getTime() + 20 * 60_000) }),
      /already have a journey at that time/);
    const second = await addVehicle(db, driver, 3, "KCB 456B");
    await assert.rejects(publish(db, driver, second, { departs: new Date(tomorrow.getTime() + 20 * 60_000) }),
      /already have a journey at that time/, "same driver in another car");
  });

  test("search finds the journey when pickup and drop-off are near its route, in its direction and time", async () => {
    const found = await search(db, amina);
    assert.equal(found.length, 1);
    const m = found[0];
    assert.equal(m.journey_id, journey);
    assert.equal(m.seats_left, 3);
    assert.equal(m.driver_name, "Otieno");
    assert.equal(m.vehicle, "Silver Toyota Axio");
    assert.equal(m.confidence, "estimated");
    assert.ok(m.pickup_distance_m < 1000, `pickup ${m.pickup_distance_m} m from the route`);
    assert.ok(Number(m.score) > 0 && Number(m.score) <= 1);
    assert.deepEqual(Object.keys(m.score_breakdown).sort(),
      ["confidence", "config_version", "corridor_m", "dropoff", "pickup", "price", "reliability", "time"]);
    assert.ok(!("plate" in m), "search never shows the plate");

    assert.equal((await search(db, amina, KAREN, JUJA)).length, 0, "pickup too far from the route");
    assert.equal((await search(db, amina, JUJA, ROYSAMBU)).length, 0, "wrong direction");
    assert.equal((await search(db, amina, ROYSAMBU, JUJA, { seats: 4 })).length, 0, "not enough seats");
    assert.equal((await search(db, amina, ROYSAMBU, JUJA, {
      earliest: new Date(tomorrow.getTime() + 5 * HOUR), latest: new Date(tomorrow.getTime() + 9 * HOUR) })).length, 0,
      "outside the time window");
    assert.equal((await search(db, driver)).length, 0, "drivers do not see their own journeys");
  });

  test("every search is recorded with its score breakdown, visible to admins only", async () => {
    const runs = await asUser(db, owner, () => rows<{ result_count: number; results: unknown[] }>(db,
      `select result_count, results from public.match_runs order by created_at`));
    assert.ok(runs.length >= 6);
    assert.equal(runs[0].result_count, 1);
    assert.equal((runs[0].results as { journey_id: string }[])[0].journey_id, journey);
    assert.equal((await asUser(db, amina, () => rows(db, `select id from public.match_runs`))).length, 0);
  });

  test("a seat request holds seats, and a retry with the same key does not book twice", async () => {
    const b1 = await request(db, amina, journey, 1, "amina-request-0001");
    const again = await request(db, amina, journey, 1, "amina-request-0001");
    assert.equal(again, b1);
    assert.deepEqual(await seats(db, journey), { seats_held: 1, seats_booked: 0 });
    await assert.rejects(request(db, amina, journey, 1, "amina-request-0002"), /already have a booking/);
    await assert.rejects(request(db, brian, journey, 3), /Only 2 seats are left/);
    await assert.rejects(request(db, driver, journey), /your own journey/);

    const b = await asUser(db, amina, () => one<{ status: string; total_minor: number; terms: Record<string, unknown> }>(
      db, `select status, total_minor, terms from public.bookings where id = $1`, [b1]));
    assert.equal(b.status, "requested");
    assert.equal(b.total_minor, 20000);
    assert.equal(b.terms.payment, "pay_driver_directly");
    assert.equal(b.terms.origin, "Nairobi CBD");
    assert.equal((await search(db, amina)).length, 0, "a journey already requested is not shown again");
  });

  test("before confirmation the plate and phone numbers stay private", async () => {
    const d = await asUser(db, amina, () => one<{ plate: string | null; driver_phone: string | null; my_booking_status: string }>(
      db, `select plate, driver_phone, my_booking_status from public.journey_details($1)`, [journey]));
    assert.deepEqual(d, { plate: null, driver_phone: null, my_booking_status: "requested" });
    const list = await asUser(db, driver, () => rows<{ passenger_name: string; passenger_phone: string | null; message: string }>(
      db, `select passenger_name, passenger_phone, message from public.journey_passengers($1)`, [journey]));
    assert.deepEqual(list, [{ passenger_name: "Amina", passenger_phone: null, message: "I have one small bag" }]);
  });

  test("only the driver can answer, and accepting confirms the seats", async () => {
    const b1 = (await one<{ id: string }>(db, `select id from public.bookings where passenger_id = $1`, [amina])).id;
    await assert.rejects(asUser(db, amina, () => db.query(`select public.respond_to_booking($1, true)`, [b1])), /Booking not found/);
    await assert.rejects(asUser(db, brian, () => db.query(`select public.respond_to_booking($1, true)`, [b1])), /Booking not found/);
    await asUser(db, driver, () => db.query(`select public.respond_to_booking($1, true)`, [b1]));
    assert.deepEqual(await seats(db, journey), { seats_held: 0, seats_booked: 1 });
    await assert.rejects(asUser(db, driver, () => db.query(`select public.respond_to_booking($1, false)`, [b1])), /already been answered/);

    const d = await asUser(db, amina, () => one<{ plate: string; driver_phone: string; my_booking_status: string }>(
      db, `select plate, driver_phone, my_booking_status from public.journey_details($1)`, [journey]));
    assert.deepEqual(d, { plate: "KDA123A", driver_phone: "254711000001", my_booking_status: "confirmed" });
    const list = await asUser(db, driver, () => rows<{ passenger_phone: string }>(
      db, `select passenger_phone from public.journey_passengers($1)`, [journey]));
    assert.equal(list[0].passenger_phone, "254711000002");
  });

  test("declining and cancelling give the seats back", async () => {
    const b2 = await request(db, brian, journey, 2);
    assert.deepEqual(await seats(db, journey), { seats_held: 2, seats_booked: 1 });
    await asUser(db, driver, () => db.query(`select public.respond_to_booking($1, false, 'Car is full of luggage')`, [b2]));
    assert.deepEqual(await seats(db, journey), { seats_held: 0, seats_booked: 1 });

    const b1 = (await one<{ id: string }>(db, `select id from public.bookings where passenger_id = $1`, [amina])).id;
    await asUser(db, amina, () => db.query(`select public.cancel_booking($1, 'Plans changed')`, [b1]));
    assert.deepEqual(await seats(db, journey), { seats_held: 0, seats_booked: 0 });
    const s = await one<{ status: string }>(db, `select status from public.bookings where id = $1`, [b1]);
    assert.equal(s.status, "cancelled_by_passenger");
  });

  test("unanswered requests expire and release their seats", async () => {
    const b = await request(db, chege, journey, 2);
    await db.query(`update public.bookings set respond_by = now() - interval '1 minute' where id = $1`, [b]);
    const list = await asUser(db, driver, () => rows<{ booking_id: string; status: string }>(
      db, `select booking_id, status from public.journey_passengers($1)`, [journey]));
    assert.equal(list.find((r) => r.booking_id === b)?.status, "expired");
    assert.deepEqual(await seats(db, journey), { seats_held: 0, seats_booked: 0 });
    await assert.rejects(asUser(db, driver, () => db.query(`select public.respond_to_booking($1, true)`, [b])), /expired/);
  });

  test("seats can never be oversold, even by a direct write", async () => {
    await assert.rejects(db.query(`update public.journeys set seats_booked = 4 where id = $1`, [journey]), /check constraint/);
    await assert.rejects(db.query(`update public.journeys set seats_held = -1 where id = $1`, [journey]), /check constraint/);
  });

  test("users cannot write journeys or bookings directly, or read other people's", async () => {
    await asUser(db, chege, async () => {
      await assert.rejects(db.query(`update public.journeys set seats_total = 7 where id = $1`, [journey]), /permission denied/);
      await assert.rejects(db.query(
        `insert into public.bookings (journey_id, passenger_id, seats, pickup_name, pickup, dropoff_name, dropoff, pickup_eta,
           dropoff_eta, price_per_seat_minor, total_minor, currency, terms, idempotency_key, respond_by)
         values ($1, $2, 1, 'x', 'POINT(36.8 -1.2)', 'y', 'POINT(37 -1.1)', now(), now(), 0, 0, 'KES', '{}', 'sneaky-key', now())`,
        [journey, chege]), /permission denied/);
      await assert.rejects(db.query(`select public.expire_booking_requests()`), /permission denied/);
      await assert.rejects(db.query(`select public.journey_passengers($1)`, [journey]), /Journey not found/);
      assert.equal((await rows(db, `select id from public.vehicles`)).length, 0, "other people's vehicles hidden");
    });
    const stranger = await createAuthUser(db, { name: "Stranger" });
    await asUser(db, stranger, async () => {
      assert.equal((await rows(db, `select id from public.journeys`)).length, 0);
      assert.equal((await rows(db, `select id from public.bookings`)).length, 0);
    });
    await asUser(db, brian, async () => {
      assert.equal((await rows(db, `select id from public.journeys`)).length, 1, "a passenger sees the journey they booked");
      assert.equal((await rows(db, `select id from public.bookings`)).length, 1, "but only their own booking");
    });
  });

  test("blocking hides the journey and refuses requests, both ways", async () => {
    await asUser(db, driver, () => db.query(`insert into public.user_blocks (blocker_id, blocked_id) values ($1, $2)`, [driver, chege]));
    assert.equal((await search(db, chege)).length, 0);
    await assert.rejects(request(db, chege, journey, 1, "chege-after-block"), /not available to you/);
    assert.equal((await asUser(db, chege, () => rows(db, `select * from public.journey_details($1)`, [journey]))).length, 1,
      "they keep access to a journey they once requested");
    assert.equal((await search(db, amina)).length, 1, "others still find it");
  });

  test("a driver whose verification lapses disappears from search and cannot take bookings", async () => {
    await db.query(`update public.verification_submissions set expires_at = now() - interval '1 day'
                     where user_id = $1 and capability = 'share_private_journeys'`, [driver]);
    assert.equal((await search(db, amina)).length, 0);
    await assert.rejects(request(db, amina, journey, 1, "amina-after-lapse"), /not available at the moment/);
    await db.query(`update public.verification_submissions set expires_at = null
                     where user_id = $1 and capability = 'share_private_journeys'`, [driver]);
  });

  test("without any route the journey is a straight line between its ends and can still be found", async () => {
    const later = new Date(tomorrow.getTime() + 6 * HOUR);
    const est = await publish(db, driver, vehicle, { departs: later, route: null });
    const found = await search(db, brian, ROYSAMBU, JUJA, { earliest: later, latest: new Date(later.getTime() + 3 * HOUR) });
    const m = found.find((r) => r.journey_id === est);
    assert.ok(m, "still found near the straight line");
    assert.equal(m.confidence, "estimated");
    assert.equal(m.score_breakdown.confidence, 0.4);
  });

  test("when the driver cancels, every passenger's booking is cancelled", async () => {
    const b = await request(db, amina, journey, 1, "amina-request-0003");
    await asUser(db, driver, () => db.query(`select public.respond_to_booking($1, true)`, [b]));
    await assert.rejects(asUser(db, amina, () => db.query(`select public.cancel_journey($1)`, [journey])), /Journey not found/);
    const affected = await asUser(db, driver, async () =>
      (await one<{ n: number }>(db, `select public.cancel_journey($1, 'Car broke down') n`, [journey])).n);
    assert.equal(affected, 1);
    const s = await one<{ status: string; cancel_reason: string }>(db, `select status, cancel_reason from public.bookings where id = $1`, [b]);
    assert.deepEqual(s, { status: "cancelled_by_driver", cancel_reason: "Car broke down" });
    assert.equal((await search(db, brian)).length, 0, "cancelled journeys are not offered");
  });
});
