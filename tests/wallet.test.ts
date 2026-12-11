import { describe, test, before } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createAuthUser, freshDb, makeOwner } from "./helpers/db.ts";
import { addVehicle, approve, one, publish, request, rows } from "./helpers/rides.ts";

const WESTLANDS = { name: "Westlands", lat: -1.2676, lng: 36.8108 };
const KILIMANI = { name: "Kilimani", lat: -1.2921, lng: 36.7856 };

type Wallet = { balance_minor: string; fees_enabled: boolean; topup_min_minor: string; topup_max_minor: string; fees: Record<string, number> };

async function vehicle(db: PGlite, owner: string, category: string, seats: number, plate: string) {
  return asUser(db, owner, async () => (await one<{ id: string }>(db,
    `insert into public.vehicles (owner_id, category, make, model, colour, plate, seats)
     values ($1, $2, 'Toyota', 'Fielder', 'White', $3, $4) returning id`, [owner, category, plate, seats])).id);
}
const online = (db: PGlite, driver: string, v: string) =>
  asUser(db, driver, () => db.query(`select public.go_online($1, $2, $3, null)`, [v, WESTLANDS.lat, WESTLANDS.lng]));
const requestRide = (db: PGlite, user: string, cls: string) =>
  asUser(db, user, async () => (await one<{ id: string }>(db,
    `select public.request_ride($1, $2, $3, $4, null, $5, $6, $7, $8) id`,
    [cls, WESTLANDS.name, WESTLANDS.lat, WESTLANDS.lng, KILIMANI.name, KILIMANI.lat, KILIMANI.lng, `k-${Math.random()}`])).id);
const accept = (db: PGlite, driver: string, ride: string, payBoth = false) =>
  asUser(db, driver, () => db.query(`select public.accept_ride($1, $2)`, [ride, payBoth]));
const cancel = (db: PGlite, user: string, ride: string, reason: string | null = null) =>
  asUser(db, user, () => db.query(`select public.cancel_ride($1, $2)`, [ride, reason]));
const balance = async (db: PGlite, user: string) =>
  Number((await one<{ b: string }>(db, `select public.wallet_balance($1) b`, [user])).b);
const myWallet = (db: PGlite, user: string) => asUser(db, user, () => one<Wallet>(db, `select * from public.my_wallet()`));

/** Records a confirmed M-Pesa top-up the way the callback does: insert pending, then mark succeeded. */
async function topUp(db: PGlite, user: string, shillings: number, receipt = `R${Math.random().toString(36).slice(2, 10).toUpperCase()}`) {
  const id = (await one<{ id: string }>(db,
    `insert into public.payment_intents (user_id, provider, environment, purpose, amount, currency, payer_phone, reference, description)
     values ($1, 'mpesa-daraja', 'sandbox', 'wallet_topup', $2, 'KES', '254711000000', 'SOJONA', 'Sojona wallet top-up') returning id`,
    [user, shillings])).id;
  await db.query(`update public.payment_intents set status = 'succeeded', provider_receipt = $2, confirmed_at = now() where id = $1`, [id, receipt]);
  return id;
}
async function errorOf(p: Promise<unknown>): Promise<{ message: string; hint?: string }> {
  try {
    await p;
  } catch (e) {
    return e as { message: string; hint?: string };
  }
  throw new Error("expected an error");
}
const setFees = (db: PGlite, owner: string, on: boolean) =>
  asUser(db, owner, () => db.query(`select public.set_fee_settings($1, null, null)`, [on]));

describe("wallet and connection fees", () => {
  let db: PGlite;
  let owner: string, admin: string, taxi: string, taxi2: string, boda: string, amina: string, brian: string, sharer: string;
  let taxiCar: string, taxi2Car: string, bodaBike: string;

  before(async () => {
    db = await freshDb();
    owner = await createAuthUser(db, { name: "Owner", email: "owner@example.com" });
    admin = await createAuthUser(db, { name: "Admin", email: "admin@example.com" });
    taxi = await createAuthUser(db, { name: "Wanjiru", phone: "254711000012" });
    taxi2 = await createAuthUser(db, { name: "Otieno", phone: "254711000015" });
    boda = await createAuthUser(db, { name: "Kamau", phone: "254711000010" });
    amina = await createAuthUser(db, { name: "Amina", phone: "254711000002" });
    brian = await createAuthUser(db, { name: "Brian", phone: "254711000003" });
    sharer = await createAuthUser(db, { name: "Njeri", phone: "254711000020" });
    await makeOwner(db, owner);
    await db.query(`insert into public.platform_admins (user_id, role) values ($1, 'admin')`, [admin]);
    for (const d of [taxi, taxi2, boda]) {
      await approve(db, owner, d, "identity");
      await approve(db, owner, d, "drive_commercial_passengers");
    }
    await approve(db, owner, sharer, "identity");
    await approve(db, owner, sharer, "share_private_journeys");
    taxiCar = await vehicle(db, taxi, "saloon", 4, "kdc 789d");
    taxi2Car = await vehicle(db, taxi2, "saloon", 4, "kdd 790e");
    bodaBike = await vehicle(db, boda, "motorbike", 1, "kmfa 123b");
  });

  test("fees start switched off: a link-up is recorded at no charge", async () => {
    const w = await myWallet(db, amina);
    assert.equal(w.fees_enabled, false);
    assert.equal(Number(w.balance_minor), 0);
    assert.equal(Number(w.topup_min_minor), 1000);
    assert.equal(Number(w.topup_max_minor), 25000000);
    assert.deepEqual(w.fees, { car: 1000, motorbike: 500, tuktuk: 500, ride_share: 1000, cargo: 1000, matatu: 1000, booking_link: 500,
      road_help_listing: 10000, road_help_contacts: 2000 });

    await online(db, taxi, taxiCar);
    const ride = await requestRide(db, amina, "car");
    await accept(db, taxi, ride);
    const c = await one<{ payer: string; fee_minor: string }>(db, `select payer, fee_minor from public.connections where subject_id = $1`, [ride]);
    assert.deepEqual([c.payer, Number(c.fee_minor)], ["free", 0]);
    assert.equal((await rows(db, `select 1 from public.wallet_entries`)).length, 0);
    await cancel(db, amina, ride);
  });

  test("only the platform owner switches fees on or changes them, and it is audited", async () => {
    await assert.rejects(asUser(db, admin, () => db.query(`select public.set_fee_settings(true, null, null)`)), /Only the platform owner/);
    await assert.rejects(asUser(db, amina, () => db.query(`select public.set_connection_fee('car', 0)`)), /Only the platform owner/);
    await assert.rejects(asUser(db, owner, () => db.query(`select public.set_fee_settings(true, null, null)`), "aal1"), /Only the platform owner/,
      "the owner needs two-factor sign-in too");
    await assert.rejects(asUser(db, owner, () => db.query(`select public.set_connection_fee('car', 1050)`)), /whole shillings/);
    await setFees(db, owner, true);
    const audit = await rows<{ action: string }>(db, `select action from public.audit_log where action like 'fees.%'`);
    assert.deepEqual(audit.map((a) => a.action), ["fees.settings_changed"]);
    assert.equal((await myWallet(db, amina)).fees_enabled, true);
  });

  test("a confirmed top-up is credited exactly once; failed or pending ones never are", async () => {
    const intent = await topUp(db, amina, 50, "SKA1B2C3D4");
    assert.equal(await balance(db, amina), 5000);
    // A replayed confirmation can't re-open or re-credit the payment.
    await assert.rejects(db.query(`update public.payment_intents set status = 'pending' where id = $1`, [intent]), /already succeeded/);
    await db.query(`update public.payment_intents set status = 'succeeded' where id = $1`, [intent]);
    assert.equal(await balance(db, amina), 5000);

    const failed = (await one<{ id: string }>(db,
      `insert into public.payment_intents (user_id, provider, environment, purpose, amount, currency, payer_phone, reference, description)
       values ($1, 'mpesa-daraja', 'sandbox', 'wallet_topup', 100, 'KES', '254711000002', 'SOJONA', 'top-up') returning id`, [amina])).id;
    assert.equal(await balance(db, amina), 5000, "pending is not credited");
    await db.query(`update public.payment_intents set status = 'failed', status_detail = 'Amount mismatch; held for review' where id = $1`, [failed]);
    assert.equal(await balance(db, amina), 5000, "failed is not credited");

    const entries = await asUser(db, amina, () => rows<{ kind: string; amount_minor: string; balance_after: string; reference: string; description: string }>(db,
      `select kind, amount_minor, balance_after, reference, description from public.wallet_entries`));
    assert.equal(entries.length, 1);
    assert.equal(entries[0].kind, "topup");
    assert.equal(Number(entries[0].balance_after), 5000);
    assert.match(entries[0].reference, /^TOP-[0-9A-F]{12}$/);
    assert.match(entries[0].description, /SKA1B2C3D4/);
    const notice = await asUser(db, amina, () => one<{ kind: string }>(db, `select kind from public.notifications where kind = 'wallet_credited'`));
    assert.ok(notice);
  });

  test("top-ups must be KSh 10 to 250,000, M-Pesa's limit for one payment", async () => {
    await assert.rejects(topUp(db, brian, 9), /between KSh 10 and KSh 250000/);
    await assert.rejects(topUp(db, brian, 250001), /between KSh 10 and KSh 250000/);
    await topUp(db, brian, 10);
    await topUp(db, brian, 250000);
    assert.equal(await balance(db, brian), 25001000);
    // Nobody can set the limit above what M-Pesa accepts.
    await assert.rejects(db.query(`update public.fee_settings set topup_max_minor = 25000100 where id = 1`), /topup_max_minor_check/);
  });

  test("Quick ride: accepting charges both sides KSh 10 for a car and KSh 5 for a motorbike", async () => {
    await topUp(db, taxi, 100);
    const before = [await balance(db, amina), await balance(db, taxi)];
    const ride = await requestRide(db, amina, "car");
    const open = await asUser(db, taxi, () => one<{ fee_minor: string; passenger_fee_ready: boolean }>(db,
      `select fee_minor, passenger_fee_ready from public.open_ride_requests() where ride_id = $1`, [ride]));
    assert.deepEqual([Number(open.fee_minor), open.passenger_fee_ready], [1000, true]);
    await accept(db, taxi, ride);
    assert.deepEqual([await balance(db, amina), await balance(db, taxi)], [before[0] - 1000, before[1] - 1000]);
    const mine = await asUser(db, amina, () => one<{ i_paid_minor: string; payer: string }>(db,
      `select i_paid_minor, payer from public.my_connection('ride', $1)`, [ride]));
    assert.deepEqual([Number(mine.i_paid_minor), mine.payer], [1000, "each"]);
    // Finishing the ride changes nothing about fees.
    for (const s of ["arrived", "in_progress", "completed"]) {
      await asUser(db, taxi, () => db.query(`select public.advance_ride($1, $2)`, [ride, s]));
    }
    assert.equal(await balance(db, taxi), before[1] - 1000);

    await topUp(db, boda, 20);
    await online(db, boda, bodaBike);
    const bike = await requestRide(db, brian, "motorbike");
    const b0 = await balance(db, brian);
    await accept(db, boda, bike);
    assert.deepEqual([await balance(db, brian), await balance(db, boda)], [b0 - 500, 1500]);
    await asUser(db, boda, () => db.query(`select public.advance_ride($1, 'in_progress')`, [bike]));
    await asUser(db, boda, () => db.query(`select public.advance_ride($1, 'completed')`, [bike]));
  });

  test("if the driver is short, nothing happens and the driver is told to top up", async () => {
    await online(db, taxi2, taxi2Car);
    const ride = await requestRide(db, amina, "car");
    const before = await balance(db, amina);
    const e = await errorOf(accept(db, taxi2, ride));
    assert.equal(e.hint, "own_short");
    assert.match(e.message, /Top up your wallet/);
    assert.equal(await balance(db, amina), before, "the passenger was not charged");
    assert.equal((await one<{ status: string }>(db, `select status from public.rides where id = $1`, [ride])).status, "searching");
    assert.equal((await rows(db, `select 1 from public.connections where subject_id = $1`, [ride])).length, 0);
    await cancel(db, amina, ride);
  });

  test("if the passenger is short, the driver can choose to pay both fees", async () => {
    const poor = await createAuthUser(db, { name: "Pendo", phone: "254711000030" });
    const ride = await requestRide(db, poor, "car");
    const open = await asUser(db, taxi, () => one<{ passenger_fee_ready: boolean }>(db,
      `select passenger_fee_ready from public.open_ride_requests() where ride_id = $1`, [ride]));
    assert.equal(open.passenger_fee_ready, false);
    const t0 = await balance(db, taxi);
    const e = await errorOf(accept(db, taxi, ride));
    assert.equal(e.hint, "other_short");
    assert.equal(await balance(db, taxi), t0, "nobody charged");
    await accept(db, taxi, ride, true);
    assert.deepEqual([await balance(db, poor), await balance(db, taxi)], [0, t0 - 2000]);
    const c = await one<{ payer: string; provider_paid_minor: string }>(db,
      `select payer, provider_paid_minor from public.connections where subject_id = $1`, [ride]);
    assert.deepEqual([c.payer, Number(c.provider_paid_minor)], ["provider_pays_both", 2000]);
    // If the passenger then cancels, the driver gets back everything they paid.
    await cancel(db, poor, ride, "Changed plans");
    assert.equal(await balance(db, taxi), t0);
  });

  test("the passenger cancels: the driver's fee comes back, the passenger's does not", async () => {
    const ride = await requestRide(db, amina, "car");
    const [a0, t0] = [await balance(db, amina), await balance(db, taxi)];
    await accept(db, taxi, ride);
    await cancel(db, amina, ride, "Found a matatu");
    assert.deepEqual([await balance(db, amina), await balance(db, taxi)], [a0 - 1000, t0]);
    const refunds = await asUser(db, taxi, () => rows<{ reference: string }>(db,
      `select reference from public.wallet_entries where kind = 'fee_refund' and connection_id =
         (select id from public.connections where subject_id = $1)`, [ride]));
    assert.equal(refunds.length, 1);
    assert.match(refunds[0].reference, /^REF-/);
    assert.ok(await asUser(db, taxi, () => one(db, `select 1 from public.notifications where kind = 'fee_refunded'`)));
  });

  test("the driver cancels: the passenger's fee comes back, and the next driver's acceptance charges again", async () => {
    const ride = await requestRide(db, amina, "car");
    const [a0, t0] = [await balance(db, amina), await balance(db, taxi)];
    await accept(db, taxi, ride);
    await cancel(db, taxi, ride, "Puncture");
    assert.deepEqual([await balance(db, amina), await balance(db, taxi)], [a0, t0 - 1000]);
    await topUp(db, taxi2, 50);
    await accept(db, taxi2, ride);
    assert.equal(await balance(db, amina), a0 - 1000);
    const conns = await rows<{ status: string }>(db, `select status from public.connections where subject_id = $1 order by established_at, status`, [ride]);
    assert.deepEqual(conns.map((c) => c.status).sort(), ["cancelled_by_provider", "established"]);
    await cancel(db, amina, ride);
  });

  test("a passenger no-show: the driver who waited 5 minutes at the pickup gets their fee back", async () => {
    const ride = await requestRide(db, amina, "car");
    const [a0, t0] = [await balance(db, amina), await balance(db, taxi)];
    await accept(db, taxi, ride);
    await asUser(db, taxi, () => db.query(`select public.advance_ride($1, 'arrived')`, [ride]));
    await db.query(`update public.rides set arrived_at = now() - interval '6 minutes' where id = $1`, [ride]);
    await cancel(db, taxi, ride, "Passenger did not come");
    assert.deepEqual([await balance(db, amina), await balance(db, taxi)], [a0 - 1000, t0]);
    await cancel(db, amina, ride);
  });

  test("shared ride: confirming a booking charges both; the driver cancelling the journey refunds the passenger", async () => {
    const car = await addVehicle(db, sharer, 3, "kdg 555g");
    const journey = await publish(db, sharer, car);
    const booking = await request(db, brian, journey);
    const [b0] = [await balance(db, brian)];
    // The driver has no credit; Brian offers to pay both fees.
    const e = await errorOf(asUser(db, sharer, () => db.query(`select public.respond_to_booking($1, true)`, [booking])));
    assert.equal(e.hint, "own_short");
    await assert.rejects(asUser(db, amina, () => db.query(`select public.set_booking_pay_both($1, true)`, [booking])), /not found/);
    await asUser(db, brian, () => db.query(`select public.set_booking_pay_both($1, true)`, [booking]));
    await asUser(db, sharer, () => db.query(`select public.respond_to_booking($1, true)`, [booking]));
    assert.deepEqual([await balance(db, brian), await balance(db, sharer)], [b0 - 2000, 0]);

    await asUser(db, sharer, () => db.query(`select public.cancel_journey($1, 'Car broke down')`, [journey]));
    assert.equal(await balance(db, brian), b0, "Brian gets back both fees he paid");
    const c = await one<{ status: string; refunded_minor: string }>(db,
      `select status, refunded_minor from public.connections where subject_id = $1`, [booking]);
    assert.deepEqual([c.status, Number(c.refunded_minor)], ["cancelled_by_provider", 2000]);
  });

  test("shared ride: a passenger who cancels a confirmed booking loses their fee; the driver's comes back", async () => {
    await topUp(db, sharer, 20);
    const car = (await one<{ id: string }>(db, `select id from public.vehicles where owner_id = $1`, [sharer])).id;
    const journey = await publish(db, sharer, car, { departs: new Date(Date.now() + 48 * 3_600_000) });
    const booking = await request(db, brian, journey);
    const [b0, s0] = [await balance(db, brian), await balance(db, sharer)];
    await asUser(db, sharer, () => db.query(`select public.respond_to_booking($1, true)`, [booking]));
    assert.deepEqual([await balance(db, brian), await balance(db, sharer)], [b0 - 1000, s0 - 1000]);
    await asUser(db, brian, () => db.query(`select public.cancel_booking($1, 'Plans changed')`, [booking]));
    assert.deepEqual([await balance(db, brian), await balance(db, sharer)], [b0 - 1000, s0]);
    // Cancelling again changes nothing.
    await assert.rejects(asUser(db, brian, () => db.query(`select public.cancel_booking($1)`, [booking])), /cannot be cancelled/);
    assert.equal(await balance(db, sharer), s0);
  });

  test("linking up twice never charges twice", async () => {
    const ride = await requestRide(db, amina, "car");
    const [a0, t0] = [await balance(db, amina), await balance(db, taxi)];
    const first = await one<{ id: string }>(db,
      `select public.establish_connection('ride', $1, 'car', $2, $3, $3) id`, [ride, amina, taxi]);
    const second = await one<{ id: string }>(db,
      `select public.establish_connection('ride', $1, 'car', $2, $3, $3) id`, [ride, amina, taxi]);
    assert.equal(first.id, second.id);
    assert.deepEqual([await balance(db, amina), await balance(db, taxi)], [a0 - 1000, t0 - 1000]);
    await db.query(`select public.end_connection('ride', $1, 'customer')`, [ride]);
    await db.query(`select public.end_connection('ride', $1, 'customer')`, [ride]);
    assert.equal(await balance(db, taxi), t0, "refunded once");
    await cancel(db, amina, ride);
  });

  test("users can't touch money directly, see others' wallets or call internal functions", async () => {
    await assert.rejects(asUser(db, amina, () => db.query(`update public.wallets set balance_minor = 999999 where user_id = $1`, [amina])), /permission denied/);
    await assert.rejects(asUser(db, amina, () => db.query(
      `insert into public.wallet_entries (user_id, kind, amount_minor, balance_after, reference, description) values ($1, 'adjustment', 100, 100, 'X', 'x')`, [amina])), /permission denied/);
    await assert.rejects(asUser(db, amina, () => db.query(`select public.establish_connection('ride', gen_random_uuid(), 'car', $1, $2, $1)`, [amina, taxi])), /permission denied/);
    await assert.rejects(asUser(db, amina, () => db.query(`select public.end_connection('ride', gen_random_uuid(), 'customer')`)), /permission denied/);
    await assert.rejects(asUser(db, amina, () => db.query(`select public.wallet_balance($1)`, [taxi])), /permission denied/);
    const theirs = await asUser(db, amina, () => rows(db, `select * from public.wallet_entries where user_id = $1`, [taxi]));
    assert.equal(theirs.length, 0);
    const wallets = await asUser(db, amina, () => rows<{ user_id: string }>(db, `select user_id from public.wallets`));
    assert.deepEqual(wallets.map((w) => w.user_id), [amina]);
    // Even the database owner can't rewrite the ledger.
    await assert.rejects(db.query(`update public.wallet_entries set amount_minor = 1 where user_id = $1`, [amina]), /cannot be changed/);
    await assert.rejects(db.query(`delete from public.wallet_entries where user_id = $1`, [amina]), /cannot be changed/);
  });

  test("wallet corrections: owner only, with a reason, never below zero, and audited", async () => {
    await assert.rejects(asUser(db, admin, () => db.query(`select public.adjust_wallet($1, 500, 'Goodwill credit')`, [amina])), /Only the platform owner/);
    await assert.rejects(asUser(db, owner, () => db.query(`select public.adjust_wallet($1, 500, '')`, [amina])), /reason/);
    const a0 = await balance(db, amina);
    await assert.rejects(asUser(db, owner, () => db.query(`select public.adjust_wallet($1, $2, 'Reverse duplicate')`, [amina, -(a0 + 100)])), /below zero/);
    await asUser(db, owner, () => db.query(`select public.adjust_wallet($1, 500, 'M-Pesa reversal R123 credited by hand')`, [amina]));
    assert.equal(await balance(db, amina), a0 + 500);
    const e = await one<{ reason: string; created_by: string }>(db,
      `select reason, created_by from public.wallet_entries where kind = 'adjustment' and user_id = $1`, [amina]);
    assert.deepEqual([e.reason, e.created_by], ["M-Pesa reversal R123 credited by hand", owner]);
    const audit = await one<{ details: { amount_minor: number } }>(db, `select details from public.audit_log where action = 'wallet.adjusted'`);
    assert.equal(audit.details.amount_minor, 500);
  });

  test("admins see fee income by service; others can't", async () => {
    await assert.rejects(asUser(db, amina, () => db.query(`select * from public.fee_revenue(now() - interval '1 day', now() + interval '1 day')`)), /Administrators only/);
    const rev = await asUser(db, admin, () => rows<{ service: string; connections: string; charged_minor: string; refunded_minor: string; net_minor: string }>(db,
      `select * from public.fee_revenue(now() - interval '1 day', now() + interval '1 day')`));
    const by = Object.fromEntries(rev.map((r) => [r.service, r]));
    assert.equal(Number(by.motorbike.charged_minor), 1000);
    for (const r of rev) assert.equal(Number(r.net_minor), Number(r.charged_minor) - Number(r.refunded_minor));
    // The ledger and the connections agree: every fee debit minus every refund equals net income.
    const ledger = await one<{ net: string }>(db,
      `select -sum(amount_minor) net from public.wallet_entries where kind in ('connection_fee', 'fee_refund')`);
    assert.equal(Number(ledger.net), rev.reduce((s, r) => s + Number(r.net_minor), 0));
  });
});
