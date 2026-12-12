import { describe, test } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { applyMigration, asUser, createAuthUser, freshDb } from "./helpers/db.ts";
import { one } from "./helpers/rides.ts";

const MIGRATION = "20261212000100";

const balance = async (db: PGlite, user: string) =>
  Number((await one<{ b: string }>(db, `select public.wallet_balance($1) b`, [user])).b);

async function topUp(db: PGlite, user: string, shillings: number) {
  const id = (await one<{ id: string }>(db,
    `insert into public.payment_intents (user_id, provider, environment, purpose, amount, currency, payer_phone, reference, description)
     values ($1, 'mpesa-daraja', 'production', 'wallet_topup', $2, 'KES', '254711000000', 'SOJONA', 'Sojona wallet top-up') returning id`,
    [user, shillings])).id;
  await db.query(`update public.payment_intents set status = 'succeeded', provider_receipt = $2, confirmed_at = now() where id = $1`,
    [id, `R${Math.random().toString(36).slice(2, 11).toUpperCase()}`]);
}

describe("12 Dec 2026: starting fares and two doubled top-ups, on a live database", () => {
  test("people who already have accounts: past top-ups count towards the two, past bonuses stay", async () => {
    const db = await freshDb({ pilot: true, before: MIGRATION });
    const fresh = await createAuthUser(db, { name: "Never topped up" });
    const once = await createAuthUser(db, { name: "Topped up once" });
    const twice = await createAuthUser(db, { name: "Topped up twice" });
    await topUp(db, once, 200);                      // old rule: KSh 100 extra
    await topUp(db, twice, 10); await topUp(db, twice, 30);
    assert.equal(await balance(db, once), 30000);
    assert.equal(await balance(db, twice), 2000 + 3000);

    await applyMigration(db, MIGRATION);

    await topUp(db, fresh, 1000);
    await topUp(db, fresh, 2000);
    await topUp(db, fresh, 3000);
    assert.equal(await balance(db, fresh), 200000 + 400000 + 300000, "first two doubled, third not");

    await topUp(db, once, 1000);
    assert.equal(await balance(db, once), 30000 + 200000, "their second top-up is doubled in full");
    await topUp(db, once, 1000);
    assert.equal(await balance(db, once), 230000 + 100000, "the third isn't");

    await topUp(db, twice, 1000);
    assert.equal(await balance(db, twice), 5000 + 100000, "two top-ups already made: nothing more");

    const mine = await asUser(db, twice, () => one<{ topups_left: number; unlocked: boolean }>(db, `select * from public.my_signup_bonus()`));
    assert.deepEqual([mine.topups_left, mine.unlocked], [0, true]);
  });

  test("starting fares: boda KSh 50, tuk-tuk KSh 50, taxi KSh 100, and the shortest trips really cost that", async () => {
    const db = await freshDb();
    const r = (await db.query<{ vehicle_class: string; minimum_minor: string; base_minor: string; per_km_minor: string }>(
      `select vehicle_class, minimum_minor, base_minor, per_km_minor from public.fare_rules where country_code = 'KE' order by vehicle_class`)).rows;
    assert.deepEqual(r.map((x) => [x.vehicle_class, Number(x.minimum_minor), Number(x.base_minor), Number(x.per_km_minor)]),
      [["car", 10000, 6000, 4000], ["motorbike", 5000, 3000, 2500], ["tuktuk", 5000, 3000, 3000]]);
    const short = (await db.query<{ c: string; k: string }>(
      `select f.vehicle_class c, q.fare_minor k from public.fare_rules f, public.ride_fare(f, 200, '2026-12-04T09:00:00Z') q
        where f.country_code = 'KE' order by 1`)).rows;
    assert.deepEqual(short.map((x) => [x.c, Number(x.k)]), [["car", 10000], ["motorbike", 5000], ["tuktuk", 5000]]);
  });
});
