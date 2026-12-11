import { describe, test, before } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createAuthUser, freshDb, makeOwner } from "./helpers/db.ts";
import { approve, one, rows } from "./helpers/rides.ts";

const WESTLANDS = { name: "Westlands", lat: -1.2676, lng: 36.8108 };
const KILIMANI = { name: "Kilimani", lat: -1.2921, lng: 36.7856 };
const CBD = { lat: -1.2864, lng: 36.8172 };

// Google Play requires in-app account deletion. Records others rely on (payments, trips) stay, but
// the person behind them is gone: no name, contacts, documents or way back in.
describe("delete account: the person disappears, the records others need stay", () => {
  let db: PGlite;
  let owner: string, boda: string, amina: string, bike: string;

  const del = (who: string, word = "DELETE") => asUser(db, who, () => db.query(`select public.delete_my_account($1)`, [word]));
  const requestRide = (who: string) => asUser(db, who, async () => (await one<{ id: string }>(db,
    `select public.request_ride('motorbike', $1, $2, $3, null, $4, $5, $6, $7) id`,
    [WESTLANDS.name, WESTLANDS.lat, WESTLANDS.lng, KILIMANI.name, KILIMANI.lat, KILIMANI.lng, `k-${Math.random()}`])).id);

  before(async () => {
    db = await freshDb();
    owner = await createAuthUser(db, { name: "Owner", email: "owner@example.com" });
    boda = await createAuthUser(db, { name: "Kamau", phone: "254711000010" });
    amina = await createAuthUser(db, { name: "Amina", email: "amina@example.com" });
    await makeOwner(db, owner);
    await approve(db, owner, boda, "identity");
    await approve(db, owner, boda, "drive_commercial_passengers");
    bike = await asUser(db, boda, async () => (await one<{ id: string }>(db,
      `insert into public.vehicles (owner_id, category, make, model, colour, plate, seats)
       values ($1, 'motorbike', 'Bajaj', 'Boxer', 'Red', 'kmfa 123b', 1) returning id`, [boda])).id);
  });

  test("needs the word DELETE, so a stray tap can't do it", async () => {
    await assert.rejects(del(amina, "yes"), /Type DELETE/);
  });

  test("refused while a ride is under way, for both passenger and driver", async () => {
    await asUser(db, boda, () => db.query(`select public.go_online($1, $2, $3, null)`, [bike, CBD.lat, CBD.lng]));
    const ride = await requestRide(amina);
    await asUser(db, boda, () => db.query(`select public.accept_ride($1)`, [ride]));
    await assert.rejects(del(amina), /current ride/);
    await assert.rejects(del(boda), /current ride/);
    await asUser(db, amina, () => db.query(`select public.cancel_ride($1)`, [ride]));
  });

  test("wipes the person and frees their email; past rides stay for the other side", async () => {
    await db.query(`insert into auth.sessions (user_id) values ($1)`, [amina]);
    await db.query(`insert into auth.identities (user_id) values ($1)`, [amina]);
    await asUser(db, amina, () => db.query(
      `insert into public.emergency_contacts (user_id, name, phone) values ($1, 'Mum', '254722000000')`, [amina]));
    const ridesBefore = (await rows(db, `select 1 from public.rides where passenger_id = $1`, [amina])).length;

    await del(amina);

    const p = await one<{ display_name: string; email: string | null; phone: string | null; deleted_at: string | null }>(db,
      `select display_name, email, phone, deleted_at from public.profiles where id = $1`, [amina]);
    assert.equal(p.display_name, "Deleted user");
    assert.equal(p.email, null);
    assert.ok(p.deleted_at);
    const u = await one<{ email: string; banned_until: string | null }>(db, `select email, banned_until::text from auth.users where id = $1`, [amina]);
    assert.notEqual(u.email, "amina@example.com", "the email can be used for a new account");
    assert.equal(u.banned_until, "infinity", "the old account can't be signed into");
    assert.equal((await rows(db, `select 1 from auth.sessions where user_id = $1`, [amina])).length, 0, "signed out everywhere");
    assert.equal((await rows(db, `select 1 from public.emergency_contacts where user_id = $1`, [amina])).length, 0);
    assert.equal((await rows(db, `select 1 from public.rides where passenger_id = $1`, [amina])).length, ridesBefore, "trip history kept");

    await del(amina); // a second press is harmless
  });

  test("a driver who deletes goes offline and loses their documents", async () => {
    await del(boda);
    assert.equal((await rows(db, `select 1 from public.driver_status where driver_id = $1`, [boda])).length, 0);
    assert.equal((await rows(db,
      `select 1 from public.verification_documents d join public.verification_submissions s on s.id = d.submission_id where s.user_id = $1`,
      [boda])).length, 0);
  });
});
