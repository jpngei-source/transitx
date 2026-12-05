import { describe, test, before } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createAuthUser, freshDb, makeOwner } from "./helpers/db.ts";
import { approve, one, rows } from "./helpers/rides.ts";

const WESTLANDS = { name: "Westlands", lat: -1.2676, lng: 36.8108 };
const KILIMANI = { name: "Kilimani", lat: -1.2921, lng: 36.7856 };
const CBD = { lat: -1.2864, lng: 36.8172 };

// Being online means being reachable: riders the app hasn't heard from for 5 minutes drop out of
// dispatch, and booking a ride for yourself takes you offline.
describe("online presence: only riders the app has heard from recently get requests", () => {
  let db: PGlite;
  let owner: string, boda: string, amina: string, bike: string;

  const online = (who: string, v: string) =>
    asUser(db, who, () => db.query(`select public.go_online($1, $2, $3, null)`, [v, CBD.lat, CBD.lng]));
  const silentFor = (who: string, minutes: number) =>
    db.query(`update public.driver_status set heard_at = now() - make_interval(mins => $2) where driver_id = $1`, [who, minutes]);
  const nearby = async (who: string) => (await asUser(db, who, () => rows<{ vehicle_class: string; drivers_nearby: number }>(db,
    `select * from public.quote_ride($1, $2, $3, $4)`, [WESTLANDS.lat, WESTLANDS.lng, KILIMANI.lat, KILIMANI.lng])))
    .find((q) => q.vehicle_class === "motorbike")!.drivers_nearby;
  const onMap = async (who: string) => (await asUser(db, who, () => rows(db,
    `select * from public.drivers_near($1, $2, 'motorbike')`, [WESTLANDS.lat, WESTLANDS.lng]))).length;
  const requestRide = (who: string) => asUser(db, who, async () => (await one<{ id: string }>(db,
    `select public.request_ride('motorbike', $1, $2, $3, null, $4, $5, $6, $7) id`,
    [WESTLANDS.name, WESTLANDS.lat, WESTLANDS.lng, KILIMANI.name, KILIMANI.lat, KILIMANI.lng, `k-${Math.random()}`])).id);
  const told = async (who: string, ride: string) => (await rows(db,
    `select 1 from public.notifications where user_id = $1 and kind = 'ride_requested' and ride_id = $2`, [who, ride])).length > 0;
  const isOnline = async (who: string) =>
    (await asUser(db, who, () => one<{ online: boolean }>(db, `select online from public.my_driver_status()`))).online;

  before(async () => {
    db = await freshDb();
    owner = await createAuthUser(db, { name: "Owner", email: "owner@example.com" });
    boda = await createAuthUser(db, { name: "Kamau", phone: "254711000010" });
    amina = await createAuthUser(db, { name: "Amina", phone: "254711000002" });
    await makeOwner(db, owner);
    await approve(db, owner, boda, "identity");
    await approve(db, owner, boda, "drive_commercial_passengers");
    bike = await asUser(db, boda, async () => (await one<{ id: string }>(db,
      `insert into public.vehicles (owner_id, category, make, model, colour, plate, seats)
       values ($1, 'motorbike', 'Bajaj', 'Boxer', 'Red', 'kmfa 123b', 1) returning id`, [boda])).id);
  });

  test("having the app open counts; a phone gone quiet for 5 minutes doesn't", async () => {
    await online(boda, bike);
    assert.equal(await nearby(amina), 1);
    assert.equal(await onMap(amina), 1);

    await silentFor(boda, 6);
    assert.equal(await nearby(amina), 0, "not counted as nearby");
    assert.equal(await onMap(amina), 0, "not on the live map");
    const ride = await requestRide(amina);
    assert.equal(await told(boda, ride), false, "not sent the request");
    assert.equal(await isOnline(boda), true, "still switched on: no need to press Go online again");
    await asUser(db, amina, () => db.query(`select public.cancel_ride($1)`, [ride]));
  });

  test("the app checking in puts the rider straight back", async () => {
    assert.equal(await asUser(db, boda, async () => (await one<{ ok: boolean }>(db, `select public.driver_still_here() ok`)).ok), true);
    assert.equal(await nearby(amina), 1);
    await silentFor(boda, 6);
    await asUser(db, boda, () => db.query(`select public.update_driver_location($1, $2, null)`, [CBD.lat, CBD.lng]));
    assert.equal(await nearby(amina), 1, "a position update also counts as checking in");
  });

  test("checking in never turns a rider on who went offline or whose 12 hours are up", async () => {
    await asUser(db, boda, () => db.query(`select public.go_offline()`));
    assert.equal(await asUser(db, boda, async () => (await one<{ ok: boolean }>(db, `select public.driver_still_here() ok`)).ok), false);
    assert.equal(await isOnline(boda), false);
    await online(boda, bike);
    await db.query(`update public.driver_status set online_until = now() - interval '1 minute' where driver_id = $1`, [boda]);
    assert.equal(await asUser(db, boda, async () => (await one<{ ok: boolean }>(db, `select public.driver_still_here() ok`)).ok), false);
    assert.equal(await nearby(amina), 0);
  });

  test("one account both ways: booking a ride for yourself takes you offline first", async () => {
    await online(boda, bike);
    assert.equal(await isOnline(boda), true);
    const ride = await requestRide(boda);
    assert.equal(await isOnline(boda), false, "a passenger is not an available rider");
    assert.equal(await nearby(amina), 0);
    await asUser(db, boda, () => db.query(`select public.cancel_ride($1)`, [ride]));

    await online(boda, bike);
    await asUser(db, boda, () => db.query(`select public.request_quotes('motorbike', $1, $2, $3, null, $4, $5, $6, 'quotes-key-0001')`,
      [WESTLANDS.name, WESTLANDS.lat, WESTLANDS.lng, KILIMANI.name, KILIMANI.lat, KILIMANI.lng]));
    assert.equal(await isOnline(boda), false, "asking for quotes does the same");
  });

  test("a rider in the middle of a trip can't book one for themselves", async () => {
    await online(boda, bike);
    const ride = await requestRide(amina);
    await asUser(db, boda, () => db.query(`select public.accept_ride($1, false)`, [ride]));
    await assert.rejects(requestRide(boda), /Finish the trip you are driving first/);
  });
});
