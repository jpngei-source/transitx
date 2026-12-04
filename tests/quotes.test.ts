import { describe, test, before } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createAuthUser, freshDb, makeOwner } from "./helpers/db.ts";
import { addVehicle, approve, one, publish, request, rows } from "./helpers/rides.ts";

const WESTLANDS = { name: "Westlands", lat: -1.2676, lng: 36.8108 };
const KILIMANI = { name: "Kilimani", lat: -1.2921, lng: 36.7856 };
const THIKA = { name: "Thika", lat: -1.0333, lng: 37.0693 };   // about 38 km away: outside any taxi's reach

type Open = { request_id: string; suggested_minor: string; guide_fare_minor: string; my_quote_id: string | null; amount_minor: string | null; last_offer_by: string | null };
type Detail = { quote_id: string | null; amount_minor: string | null; last_offer_by: string | null; driver_name: string | null; quote_status: string | null; status: string; ride_id: string | null };

async function vehicle(db: PGlite, owner: string, category: string, plate: string) {
  return asUser(db, owner, async () => (await one<{ id: string }>(db,
    `insert into public.vehicles (owner_id, category, make, model, colour, plate, seats)
     values ($1, $2, 'Toyota', 'Vitz', 'Blue', $3, $4) returning id`, [owner, category, plate, category === "motorbike" ? 1 : 4])).id);
}
const online = (db: PGlite, driver: string, v: string, at = WESTLANDS) =>
  asUser(db, driver, () => db.query(`select public.go_online($1, $2, $3, null)`, [v, at.lat, at.lng]));
const ask = (db: PGlite, user: string, cls = "car") =>
  asUser(db, user, async () => (await one<{ id: string }>(db,
    `select public.request_quotes($1, $2, $3, $4, 'By the gate', $5, $6, $7, $8) id`,
    [cls, WESTLANDS.name, WESTLANDS.lat, WESTLANDS.lng, KILIMANI.name, KILIMANI.lat, KILIMANI.lng, `q-${Math.random()}`])).id);
const quote = (db: PGlite, driver: string, req: string, shillings: number, note: string | null = null) =>
  asUser(db, driver, async () => (await one<{ id: string }>(db, `select public.send_quote($1, $2, $3) id`, [req, shillings * 100, note])).id);
const counter = (db: PGlite, user: string, q: string, shillings: number) =>
  asUser(db, user, () => db.query(`select public.counter_offer($1, $2, null)`, [q, shillings * 100]));
const acceptOffer = (db: PGlite, user: string, q: string, payBoth = false) =>
  asUser(db, user, async () => (await one<{ id: string }>(db, `select public.accept_offer($1, $2) id`, [q, payBoth])).id);
const balance = async (db: PGlite, user: string) => Number((await one<{ b: string }>(db, `select public.wallet_balance($1) b`, [user])).b);
async function topUp(db: PGlite, user: string, shillings: number) {
  const id = (await one<{ id: string }>(db,
    `insert into public.payment_intents (user_id, provider, environment, purpose, amount, currency, payer_phone, reference, description)
     values ($1, 'mpesa-daraja', 'sandbox', 'wallet_topup', $2, 'KES', '254711000000', 'SOJONA', 'top-up') returning id`, [user, shillings])).id;
  await db.query(`update public.payment_intents set status = 'succeeded', confirmed_at = now() where id = $1`, [id]);
}
async function errorOf(p: Promise<unknown>): Promise<{ message: string; hint?: string }> {
  try { await p; } catch (e) { return e as { message: string; hint?: string }; }
  throw new Error("expected an error");
}

describe("quotes and negotiation", () => {
  let db: PGlite;
  let owner: string, wanjiru: string, otieno: string, faraway: string, amina: string, brian: string, sharer: string;
  let wCar: string, oCar: string, fCar: string;

  before(async () => {
    db = await freshDb();
    owner = await createAuthUser(db, { name: "Owner", email: "owner@example.com" });
    wanjiru = await createAuthUser(db, { name: "Wanjiru", phone: "254711000012" });
    otieno = await createAuthUser(db, { name: "Otieno", phone: "254711000015" });
    faraway = await createAuthUser(db, { name: "Mbali", phone: "254711000016" });
    amina = await createAuthUser(db, { name: "Amina", phone: "254711000002" });
    brian = await createAuthUser(db, { name: "Brian", phone: "254711000003" });
    sharer = await createAuthUser(db, { name: "Njeri", phone: "254711000020" });
    await makeOwner(db, owner);
    for (const d of [wanjiru, otieno, faraway]) {
      await approve(db, owner, d, "identity");
      await approve(db, owner, d, "drive_commercial_passengers");
    }
    await approve(db, owner, sharer, "identity");
    await approve(db, owner, sharer, "share_private_journeys");
    wCar = await vehicle(db, wanjiru, "saloon", "kdc 100a");
    oCar = await vehicle(db, otieno, "saloon", "kdc 200b");
    fCar = await vehicle(db, faraway, "saloon", "kdc 300c");
    await asUser(db, owner, () => db.query(`select public.set_fee_settings(true, null, null)`));
    for (const u of [wanjiru, otieno, amina, brian, sharer]) await topUp(db, u, 100);
    await online(db, wanjiru, wCar);
    await online(db, otieno, oCar);
    await online(db, faraway, fCar, THIKA);
  });

  test("drivers set their own rates; quotes are suggested from them, or from platform fares if unset", async () => {
    await assert.rejects(asUser(db, amina, () => db.query(`select public.set_my_rates('car', 5000, 3000, 20000, 500, 10, null)`)),
      /Add a vehicle/);
    await asUser(db, wanjiru, () => db.query(`select public.set_my_rates('car', 5000, 3000, 20000, 500, 0, 'Big boot, luggage free')`));
    const req = await ask(db, amina);
    const mine = await asUser(db, wanjiru, () => one<Open>(db, `select * from public.open_quote_requests() where request_id = $1`, [req]));
    const theirs = await asUser(db, otieno, () => one<Open>(db, `select * from public.open_quote_requests() where request_id = $1`, [req]));
    assert.notEqual(mine.suggested_minor, theirs.suggested_minor, "Wanjiru's own rates differ from the platform's");
    assert.equal(theirs.suggested_minor, theirs.guide_fare_minor, "no rates set: the platform fare (no per-minute in mine)");
    assert.equal(Number(mine.suggested_minor) % 1000, 0, "rounded to 10 shillings");
    const far = await asUser(db, faraway, () => rows(db, `select * from public.open_quote_requests()`));
    assert.equal(far.length, 0, "too far away to be asked");
    const notified = await rows<{ user_id: string }>(db, `select user_id from public.notifications where kind = 'quote_requested' and data ->> 'request_id' = $1`, [req]);
    assert.deepEqual(notified.map((n) => n.user_id).sort(), [wanjiru, otieno].sort());
    await asUser(db, amina, () => db.query(`select public.cancel_quote_request($1)`, [req]));
  });

  test("asking and quoting are free, and one request is open at a time", async () => {
    const a0 = await balance(db, amina);
    const req = await ask(db, amina);
    await assert.rejects(ask(db, amina), /already getting quotes/);
    await quote(db, wanjiru, req, 400);
    await assert.rejects(quote(db, wanjiru, req, 380), /already quoted/);
    await assert.rejects(quote(db, otieno, req, 5), /at least KSh 10/);
    assert.equal(await balance(db, amina), a0);
    assert.ok(await asUser(db, amina, () => one(db, `select 1 from public.notifications where kind = 'quote_received'`)));
    await asUser(db, amina, () => db.query(`select public.cancel_quote_request($1)`, [req]));
    const q = await one<{ status: string }>(db, `select status from public.quotes where request_id = $1`, [req]);
    assert.equal(q.status, "lost");
  });

  test("counter-offers alternate, every offer is kept, and the agreed price starts a ride with both fees charged", async () => {
    const req = await ask(db, amina);
    const qW = await quote(db, wanjiru, req, 450, "Can be there in 4 minutes");
    const qO = await quote(db, otieno, req, 500);
    const list = await asUser(db, amina, () => rows<Detail>(db, `select * from public.quote_request_details($1)`, [req]));
    assert.deepEqual(list.map((d) => Number(d.amount_minor)), [45000, 50000], "cheapest first");
    assert.equal(list[0].driver_name, "Wanjiru");

    await assert.rejects(counter(db, wanjiru, qW, 440), /Wait for the other person/);
    await assert.rejects(acceptOffer(db, wanjiru, qW), /other person has to accept/);
    await counter(db, amina, qW, 350);
    await assert.rejects(counter(db, amina, qW, 340), /Wait for the other person/);
    await counter(db, wanjiru, qW, 400);
    const history = await asUser(db, amina, () => rows<{ by_role: string; amount_minor: string }>(db, `select * from public.quote_history($1)`, [qW]));
    assert.deepEqual(history.map((h) => [h.by_role, Number(h.amount_minor)]), [["driver", 45000], ["passenger", 35000], ["driver", 40000]]);
    await assert.rejects(db.query(`update public.quote_offers set amount_minor = 1 where quote_id = $1`, [qW]), /cannot be changed/);
    await assert.rejects(db.query(`delete from public.quote_offers where quote_id = $1`, [qW]), /cannot be changed/);
    assert.equal(await asUser(db, brian, () => rows(db, `select * from public.quote_history($1)`, [qW])).then((r) => r.length), 0,
      "others can't see the haggling");

    const [a0, w0, o0] = [await balance(db, amina), await balance(db, wanjiru), await balance(db, otieno)];
    const ride = await acceptOffer(db, amina, qW);
    const r = await one<{ status: string; fare_minor: string; driver_id: string; quote_id: string }>(db,
      `select status, fare_minor, driver_id, quote_id from public.rides where id = $1`, [ride]);
    assert.deepEqual([r.status, Number(r.fare_minor), r.driver_id, r.quote_id], ["accepted", 40000, wanjiru, qW], "price locked");
    assert.deepEqual([await balance(db, amina), await balance(db, wanjiru), await balance(db, otieno)], [a0 - 1000, w0 - 1000, o0]);
    assert.equal((await one<{ status: string }>(db, `select status from public.quotes where id = $1`, [qO])).status, "lost");
    assert.equal((await one<{ status: string }>(db, `select status from public.quote_requests where id = $1`, [req])).status, "agreed");
    // A retry returns the same ride and charges nobody again.
    assert.equal(await acceptOffer(db, amina, qW), ride);
    assert.equal(await balance(db, amina), a0 - 1000);
    // Phone numbers now appear, as for any accepted ride.
    const d = await asUser(db, amina, () => one<{ driver_phone: string | null; plate: string | null }>(db, `select * from public.ride_details($1)`, [ride]));
    assert.ok(d.driver_phone && d.plate);
    await assert.rejects(counter(db, amina, qO, 300), /has ended/);

    for (const s of ["arrived", "in_progress", "completed"]) {
      await asUser(db, wanjiru, () => db.query(`select public.advance_ride($1, $2)`, [ride, s]));
    }
  });

  test("if a wallet is short nothing is agreed; the other side can pay both", async () => {
    const poor = await createAuthUser(db, { name: "Pendo", phone: "254711000030" });
    const req = await ask(db, poor);
    const q = await quote(db, otieno, req, 420);
    const e = await errorOf(acceptOffer(db, poor, q));
    assert.equal(e.hint, "own_short");
    assert.equal((await rows(db, `select 1 from public.rides where passenger_id = $1`, [poor])).length, 0, "no ride was created");
    assert.equal((await one<{ status: string }>(db, `select status from public.quotes where id = $1`, [q])).status, "open");
    await counter(db, poor, q, 380);
    const o0 = await balance(db, otieno);
    const e2 = await errorOf(acceptOffer(db, otieno, q));
    assert.equal(e2.hint, "other_short");
    const ride = await acceptOffer(db, otieno, q, true);
    assert.equal(await balance(db, otieno), o0 - 2000);
    // A driver who cancels a negotiated ride ends it (no one else agreed to that price) and the passenger's side is refunded.
    const out = await asUser(db, otieno, () => one<{ s: string }>(db, `select public.cancel_ride($1, 'Car trouble') s`, [ride]));
    assert.equal(out.s, "cancelled_by_driver");
    assert.equal(await balance(db, poor), 0, "the passenger paid nothing, so nothing to return");
    assert.equal(await balance(db, otieno), o0 - 2000, "the driver cancelled, so their payment is not returned");
    const free = await asUser(db, otieno, () => one<{ current_ride: string | null }>(db, `select * from public.my_driver_status()`));
    assert.equal(free.current_ride, null);
  });

  test("chat before agreement hides phone numbers and records the attempt", async () => {
    const req = await ask(db, brian);
    const q = await quote(db, wanjiru, req, 400);
    await asUser(db, brian, () => db.query(`select public.send_quote_message($1, $2)`, [q, "Call me on 0712 345 678 or +254-722-000111 please"]));
    await asUser(db, wanjiru, () => db.query(`select public.send_quote_message($1, $2)`, [q, "I'm at the Shell, plate KDC 100A, 5 minutes"]));
    const msgs = await asUser(db, wanjiru, () => rows<{ body: string; hidden_numbers: boolean }>(db,
      `select body, hidden_numbers from public.quote_messages where quote_id = $1 order by created_at`, [q]));
    assert.equal(msgs[0].body, "Call me on [number hidden] or [number hidden] please");
    assert.equal(msgs[0].hidden_numbers, true);
    assert.equal(msgs[1].body, "I'm at the Shell, plate KDC 100A, 5 minutes", "short numbers and plates are fine");
    const blocks = await rows<{ user_id: string; context: string }>(db, `select user_id, context from public.contact_share_blocks`);
    assert.deepEqual(blocks.map((b) => [b.user_id, b.context]), [[brian, "quote"]]);
    await assert.rejects(asUser(db, amina, () => db.query(`select public.send_quote_message($1, 'hi')`, [q])), /Quote not found/);
    await assert.rejects(asUser(db, amina, () => db.query(`select public.hide_contact_numbers('x')`)), /permission denied/);
    assert.equal(await asUser(db, amina, () => rows(db, `select * from public.quote_messages`)).then((r) => r.length), 0);
    await asUser(db, brian, () => db.query(`select public.cancel_quote_request($1)`, [req]));
    await assert.rejects(asUser(db, brian, () => db.query(`select public.send_quote_message($1, 'still there?')`, [q])), /has ended/);
  });

  test("requests expire after 10 minutes, and nobody can agree on an expired quote", async () => {
    const req = await ask(db, brian);
    const q = await quote(db, otieno, req, 400);
    await db.query(`update public.quote_requests set expires_at = now() - interval '1 second' where id = $1`, [req]);
    await assert.rejects(acceptOffer(db, brian, q), /has ended/);
    const seen = await asUser(db, brian, () => one<Detail>(db, `select * from public.quote_request_details($1)`, [req]));
    assert.equal(seen.status, "expired");
    const r = await one<{ status: string }>(db, `select status from public.quote_requests where id = $1`, [req]);
    assert.equal(r.status, "expired");
    assert.equal((await one<{ status: string }>(db, `select status from public.quotes where id = $1`, [q])).status, "expired");
  });

  test("each side can make at most 5 offers on a quote", async () => {
    const req = await ask(db, brian);
    const q = await quote(db, otieno, req, 900);
    let price = 300;
    for (let i = 0; i < 4; i++) {
      await counter(db, brian, q, price += 10);
      await counter(db, otieno, q, 900 - i * 10 - 10);
    }
    await counter(db, brian, q, price += 10);   // Brian's 5th
    await assert.rejects(counter(db, otieno, q, 700), /made 5 offers/, "Otieno already made 5 (the quote and 4 counters)");
    await asUser(db, brian, () => db.query(`select public.cancel_quote_request($1)`, [req]));
  });

  test("shared rides: price per seat can be negotiated within the cost-sharing range", async () => {
    const car = await addVehicle(db, sharer, 3, "kdg 555g");
    const journey = await publish(db, sharer, car);   // KSh 200 per seat, CBD to Thika
    const booking = await request(db, amina, journey);
    const range = await one<{ min_minor: string; max_minor: string }>(db, `select * from public.seat_price_range($1)`, [booking]);
    assert.ok(Number(range.min_minor) < 20000 && Number(range.max_minor) > 20000);
    await assert.rejects(asUser(db, amina, () => db.query(`select public.offer_seat_price($1, $2)`, [booking, Number(range.min_minor) - 1000])),
      /between KSh/);
    await asUser(db, amina, () => db.query(`select public.offer_seat_price($1, 15000)`, [booking]));
    await assert.rejects(asUser(db, amina, () => db.query(`select public.offer_seat_price($1, 14000)`, [booking])), /Wait for the other person/);
    await asUser(db, sharer, () => db.query(`select public.offer_seat_price($1, 18000)`, [booking]));
    await assert.rejects(asUser(db, sharer, () => db.query(`select public.respond_to_booking($1, true)`, [booking])),
      /Waiting for the passenger/);
    // Booking chat hides numbers while the booking is still a request.
    await asUser(db, amina, () => db.query(`insert into public.messages (booking_id, sender_id, body) values ($1, $2, 'my number 0722111222')`, [booking, amina]));
    const m = await one<{ body: string }>(db, `select body from public.messages where booking_id = $1`, [booking]);
    assert.equal(m.body, "my number [number hidden]");

    const [a0, s0] = [await balance(db, amina), await balance(db, sharer)];
    const st = await asUser(db, amina, () => one<{ s: string }>(db, `select public.accept_seat_price($1) s`, [booking]));
    assert.equal(st.s, "confirmed");
    const b = await one<{ price_per_seat_minor: string; total_minor: string }>(db, `select price_per_seat_minor, total_minor from public.bookings where id = $1`, [booking]);
    assert.deepEqual([Number(b.price_per_seat_minor), Number(b.total_minor)], [18000, 18000]);
    assert.deepEqual([await balance(db, amina), await balance(db, sharer)], [a0 - 1000, s0 - 1000]);
    const h = await asUser(db, sharer, () => rows<{ by_role: string }>(db, `select * from public.booking_price_history($1)`, [booking]));
    assert.deepEqual(h.map((x) => x.by_role), ["passenger", "driver"]);
    const seats = await one<{ seats_booked: number; seats_held: number }>(db, `select seats_booked, seats_held from public.journeys where id = $1`, [journey]);
    assert.deepEqual([seats.seats_booked, seats.seats_held], [1, 0]);
  });

  test("the driver can still confirm at the passenger's price", async () => {
    const car = (await one<{ id: string }>(db, `select id from public.vehicles where owner_id = $1`, [sharer])).id;
    const journey = await publish(db, sharer, car, { departs: new Date(Date.now() + 50 * 3_600_000) });
    const booking = await request(db, brian, journey);
    await asUser(db, brian, () => db.query(`select public.offer_seat_price($1, 16000)`, [booking]));
    await assert.rejects(asUser(db, brian, () => db.query(`select public.accept_seat_price($1)`, [booking])), /no price from the driver/);
    await asUser(db, sharer, () => db.query(`select public.respond_to_booking($1, true)`, [booking]));
    const b = await one<{ status: string; total_minor: string }>(db, `select status, total_minor from public.bookings where id = $1`, [booking]);
    assert.deepEqual([b.status, Number(b.total_minor)], ["confirmed", 16000]);
  });
});
