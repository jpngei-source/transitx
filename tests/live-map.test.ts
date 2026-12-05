import { describe, test, before } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createAuthUser, freshDb, makeOwner } from "./helpers/db.ts";
import { approve, one, rows } from "./helpers/rides.ts";

// Westlands roundabout and points about 200 m north and 50 m east of it.
const HERE = { lat: -1.2676, lng: 36.8108 };
const NORTH = { lat: -1.2658, lng: 36.8108 };
const FAR = { lat: -1.3197, lng: 36.7073 }; // Karen, about 13 km away

type Near = { vehicle_class: string; lat: number; lng: number; heading_deg: number | null; speed_kmh: number;
  moving: boolean; busy: boolean; seen_s: number; distance_m: number };

describe("live map of nearby drivers", () => {
  let db: PGlite;
  let owner: string, boda: string, taxi: string, far: string, amina: string;

  const bike = (d: string, category: string, plate: string, seats: number) =>
    asUser(db, d, async () => (await one<{ id: string }>(db,
      `insert into public.vehicles (owner_id, category, make, model, colour, plate, seats)
       values ($1, $2, 'Boxer', 'BM150', 'Red', $3, $4) returning id`, [d, category, plate, seats])).id);
  const online = (d: string, v: string, p: { lat: number; lng: number }) =>
    asUser(db, d, () => db.query(`select public.go_online($1, $2, $3, null)`, [v, p.lat, p.lng]));
  const move = (d: string, p: { lat: number; lng: number }) =>
    asUser(db, d, () => db.query(`select public.update_driver_location($1, $2, null)`, [p.lat, p.lng]));
  const near = (u: string, cls: string | null = null) =>
    asUser(db, u, () => rows<Near>(db, `select * from public.drivers_near($1, $2, $3)`, [HERE.lat, HERE.lng, cls]));

  before(async () => {
    db = await freshDb();
    owner = await createAuthUser(db, { name: "Owner", email: "owner@example.com" });
    boda = await createAuthUser(db, { name: "Kamau", phone: "254711000010" });
    taxi = await createAuthUser(db, { name: "Wanjiru", phone: "254711000012" });
    far = await createAuthUser(db, { name: "Far", phone: "254711000013" });
    amina = await createAuthUser(db, { name: "Amina", phone: "254711000002" });
    await makeOwner(db, owner);
    for (const d of [boda, taxi, far]) {
      await approve(db, owner, d, "identity");
      await approve(db, owner, d, "drive_commercial_passengers");
    }
    await online(boda, await bike(boda, "motorbike", "kmfa 123b", 1), HERE);
    await online(taxi, await bike(taxi, "saloon", "kdc 789d", 4), { lat: HERE.lat, lng: HERE.lng + 0.0005 });
    await online(far, await bike(far, "motorbike", "kmfb 456c", 1), FAR);
  });

  test("passengers see online drivers within 5 km, nearest first, without names or plates", async () => {
    const list = await near(amina);
    assert.deepEqual(list.map((d) => d.vehicle_class), ["motorbike", "car"]);
    assert.ok(list[1].distance_m > 40 && list[1].distance_m < 70);
    assert.deepEqual(Object.keys(list[0]).sort(),
      ["busy", "distance_m", "heading_deg", "lat", "lng", "moving", "seen_s", "speed_kmh", "vehicle_class"]);
    assert.deepEqual((await near(amina, "motorbike")).map((d) => d.vehicle_class), ["motorbike"]);
    assert.equal(list[0].moving, false, "just came online: parked");
  });

  test("moving north shows speed and direction; small GPS jitter counts as standing still", async () => {
    await db.query(`update public.driver_status set located_at = now() - interval '20 seconds' where driver_id = $1`, [boda]);
    await move(boda, NORTH);
    let me = (await near(amina, "motorbike"))[0];
    assert.equal(me.moving, true);
    assert.ok(me.heading_deg === 0 || me.heading_deg === 359, `heading ${me.heading_deg}`);
    assert.ok(me.speed_kmh > 30 && me.speed_kmh < 40, `speed ${me.speed_kmh}`); // 200 m in 20 s = 36 km/h

    await db.query(`update public.driver_status set located_at = now() - interval '20 seconds' where driver_id = $1`, [boda]);
    await move(boda, { lat: NORTH.lat + 0.00003, lng: NORTH.lng });
    me = (await near(amina, "motorbike"))[0];
    assert.equal(me.speed_kmh, 0);
    assert.equal(me.heading_deg, 0, "keeps the last direction");

    await db.query(`update public.driver_status set moved_at = now() - interval '2 minutes' where driver_id = $1`, [boda]);
    me = (await near(amina, "motorbike"))[0];
    assert.equal(me.moving, false, "parked after 90 seconds without moving");
  });

  test("a driver with a customer shows as busy; offline, stale and blocked drivers are hidden", async () => {
    // Stand-in for an accepted ride (foreign keys off just for this write).
    await db.exec(`set session_replication_role = replica`);
    await db.query(`update public.driver_status set current_ride = gen_random_uuid() where driver_id = $1`, [taxi]);
    await db.exec(`set session_replication_role = default`);
    assert.equal((await near(amina, "car"))[0].busy, true);

    await db.query(`update public.driver_status set located_at = now() - interval '20 minutes' where driver_id = $1`, [taxi]);
    assert.equal((await near(amina, "car")).length, 0, "no fresh position");
    await db.query(`update public.driver_status set located_at = now(), current_ride = null where driver_id = $1`, [taxi]);

    await asUser(db, amina, () => db.query(`insert into public.user_blocks (blocker_id, blocked_id) values ($1, $2)`, [amina, taxi]));
    assert.equal((await near(amina, "car")).length, 0, "blocked");
    assert.equal((await near(taxi, "motorbike")).length, 1, "the blocked driver still sees others");

    await asUser(db, boda, () => db.query(`select public.go_offline()`));
    assert.equal((await near(amina, "motorbike")).length, 0);
  });

  test("drivers don't see themselves, and signing in is required", async () => {
    await asUser(db, boda, () => db.query(`select public.go_online((select id from public.vehicles where owner_id = $1), $2, $3, null)`,
      [boda, HERE.lat, HERE.lng]));
    assert.equal((await near(boda, "motorbike")).length, 0);
    await assert.rejects(db.query(`set role anon; select * from public.drivers_near(0, 0, null)`));
    await db.exec(`reset role`);
  });
});
