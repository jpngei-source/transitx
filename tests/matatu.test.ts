import { describe, test, before } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createAuthUser, freshDb, makeOwner } from "./helpers/db.ts";
import { approve, one, publish, rows } from "./helpers/rides.ts";

// Route 111 style: Ngong to the CBD through Karen and Prestige. Fares from the first stage in KSh.
const NGONG = { name: "Ngong", lat: -1.3527, lng: 36.6560 };
const KAREN = { name: "Karen", lat: -1.3197, lng: 36.7073 };
const PRESTIGE = { name: "Prestige", lat: -1.2995, lng: 36.7860 };
const CBD = { name: "Nairobi CBD", lat: -1.2864, lng: 36.8172 };
const NAKURU = { name: "Nakuru", lat: -0.3031, lng: 36.0800 };
const stops = (fares = [0, 50, 80, 100], minutes = [0, 20, 40, 55]) =>
  JSON.stringify([NGONG, KAREN, PRESTIGE, CBD].map((p, i) => ({ ...p, minutes: minutes[i], fare_minor: fares[i] * 100 })));

type Found = { departure_id: string; from_seq: number; to_seq: number; from_name: string; to_name: string; fare_minor: string;
  seats_left: number; board_at: Date; fee_minor: string; operator_fee_ready: boolean };
type Ticket = { status: string; my_role: string; reference: string; seats: number; total_minor: string; operator_phone: string | null;
  crew_phone: string | null; passenger_phone: string | null; plate: string; can_cancel: boolean; fee_minor: string };

const minutesFromNow = (m: number) => new Date(Date.now() + m * 60_000);
const nairobiDay = (d: Date) => new Date(d.getTime() + 3 * 3_600_000).toISOString().slice(0, 10);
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
async function psv(db: PGlite, owner: string, category: string, plate: string, seats: number) {
  return asUser(db, owner, async () => (await one<{ id: string }>(db,
    `insert into public.vehicles (owner_id, category, make, model, colour, plate, seats)
     values ($1, $2, 'Isuzu', 'NQR', 'Maroon', $3, $4) returning id`, [owner, category, plate, seats])).id);
}
const route = (db: PGlite, who: string, s = stops(), minFare = 50) =>
  asUser(db, who, async () => (await one<{ id: string }>(db,
    `select public.create_transit_route('matatu', '111', 'Ngong – CBD', $1, $2::jsonb) id`, [minFare * 100, s])).id);
const post = (db: PGlite, who: string, r: string, v: string, at: Date, seats: number, days = 1) =>
  asUser(db, who, async () => Number((await one<{ n: number }>(db,
    `select public.post_transit_departures($1, $2, $3, $4, $5, '254722000111', 'Leaves from Ngong stage') n`,
    [r, v, at.toISOString(), days, seats])).n));
// Searches on the Nairobi day of the given time, so the tests pass at any time of day (departures can cross midnight).
const find = (db: PGlite, who: string, from = NGONG, to = CBD, day = nairobiDay(minutesFromNow(60))) =>
  asUser(db, who, () => rows<Found>(db, `select * from public.search_transit($1, $2, $3, $4, $5::date)`,
    [from.lat, from.lng, to.lat, to.lng, day]));
const book = (db: PGlite, who: string, dep: string, from: number, to: number, seats = 1, payBoth = false, key = `k-${Math.random()}`) =>
  asUser(db, who, async () => (await one<{ id: string }>(db, `select public.book_transit($1, $2, $3, $4, $5, $6) id`,
    [dep, from, to, seats, payBoth, key])).id);
const ticket = (db: PGlite, who: string, id: string) => asUser(db, who, () => one<Ticket>(db, `select * from public.transit_ticket($1)`, [id]));

describe("matatu and bus: routes, departures and bookings", () => {
  let db: PGlite;
  let owner: string, sacco: string, unchecked: string, wanjiru: string, otieno: string, akinyi: string, broke: string;
  let m14: string, m33: string, departure: string, r111: string;

  before(async () => {
    db = await freshDb();
    owner = await createAuthUser(db, { name: "Owner", email: "owner@example.com" });
    sacco = await createAuthUser(db, { name: "Ngong Line Sacco", phone: "254711000050" });
    unchecked = await createAuthUser(db, { name: "Unchecked Operator", phone: "254711000051" });
    wanjiru = await createAuthUser(db, { name: "Wanjiru", phone: "254711000060" });
    otieno = await createAuthUser(db, { name: "Otieno", phone: "254711000061" });
    akinyi = await createAuthUser(db, { name: "Akinyi", phone: "254711000062" });
    broke = await createAuthUser(db, { name: "Broke Sacco", phone: "254711000052" });
    await makeOwner(db, owner);
    for (const p of [sacco, broke]) {
      await approve(db, owner, p, "identity");
      await approve(db, owner, p, "operate_public_transport");
    }
    m14 = await psv(db, sacco, "matatu", "kcb 111a", 14);
    m33 = await psv(db, sacco, "matatu", "kcc 222b", 33);
    await asUser(db, owner, () => db.query(`select public.set_fee_settings(true, null, null)`));
    for (const u of [sacco, wanjiru, otieno, akinyi]) await topUp(db, u, 100);
  });

  test("only checked operators list routes; matatus carry more seats but stay off private rides", async () => {
    assert.equal((await errorOf(route(db, unchecked))).hint, "needs_checks");
    await assert.rejects(psv(db, sacco, "saloon", "kcd 333c", 14), /vehicles_seats_check/);
    await assert.rejects(psv(db, sacco, "matatu", "kcd 334c", 40), /vehicles_seats_check/);
    await psv(db, sacco, "bus", "kcd 335c", 62);
    await approve(db, owner, sacco, "share_private_journeys");
    await assert.rejects(publish(db, sacco, m14), /Matatus and buses/);
  });

  test("routes check their stages, and fares come from the stage fares with a shortest-hop floor", async () => {
    await assert.rejects(route(db, sacco, stops([0, 50, 40, 100])), /must not go down/);
    await assert.rejects(route(db, sacco, stops([10, 50, 80, 100])), /first stage/);
    await assert.rejects(route(db, sacco, JSON.stringify([NGONG].map((p) => ({ ...p, minutes: 0, fare_minor: 0 })))), /at least two/);
    await assert.rejects(route(db, sacco, stops([0, 20, 30, 40]), 50), /below the shortest-hop/);
    r111 = await route(db, sacco);
    const fare = (a: number, b: number) => one<{ f: string }>(db, `select public.transit_fare($1, $2, $3) f`, [r111, a, b]).then((x) => Number(x.f));
    assert.equal(await fare(0, 3), 10000, "Ngong to CBD KSh 100");
    assert.equal(await fare(1, 2), 5000, "Karen to Prestige is KSh 30 by the board, so the KSh 50 floor applies");
    assert.equal(await fare(0, 2), 8000);
    assert.equal((await one<{ f: string | null }>(db, `select public.transit_fare($1, 2, 1) f`, [r111])).f, null, "no fare backwards");

    const back = await asUser(db, sacco, async () => (await one<{ id: string }>(db, `select public.create_return_route($1) id`, [r111])).id);
    const s = await rows<{ seq: number; name: string; minutes: number; fare_minor: string }>(db,
      `select seq, name, minutes, fare_minor from public.transit_stops where route_id = $1 order by seq`, [back]);
    assert.deepEqual(s.map((x) => [x.name, x.minutes, Number(x.fare_minor)]),
      [["Nairobi CBD", 0, 0], ["Prestige", 15, 2000], ["Karen", 35, 5000], ["Ngong", 55, 10000]]);
    assert.equal((await one<{ name: string }>(db, `select name from public.transit_routes where id = $1`, [back])).name, "Nairobi CBD – Ngong");

    await asUser(db, sacco, () => db.query(`select public.set_transit_fares($1, 6000, $2::bigint[])`, [back, [0, 3000, 6000, 12000]]));
    assert.equal(Number((await one<{ f: string }>(db, `select public.transit_fare($1, 0, 1) f`, [back])).f), 6000);
  });

  test("departures: seats within the vehicle, no double use of a vehicle, repeat daily", async () => {
    await assert.rejects(post(db, sacco, r111, m14, minutesFromNow(60), 15), /between 1 and the vehicle's 14 seats/);
    await assert.rejects(post(db, sacco, r111, m14, minutesFromNow(5), 10), /10 minutes to 14 days/);
    assert.equal(await post(db, sacco, r111, m14, minutesFromNow(60), 2), 1);
    await assert.rejects(post(db, sacco, r111, m14, minutesFromNow(90), 2), /already on another departure/);
    assert.equal(await post(db, sacco, r111, m33, minutesFromNow(24 * 60 + 300), 20, 3), 3);
    departure = (await one<{ id: string }>(db, `select id from public.transit_departures where vehicle_id = $1`, [m14])).id;
  });

  test("passengers find a departure by the nearest stages and book at the fixed fare; both sides pay the fee once", async () => {
    const found = await find(db, wanjiru);
    const d = found.find((f) => f.departure_id === departure)!;
    assert.ok(d, "found by places near the stages");
    assert.equal(d.from_name, "Ngong");
    assert.equal(d.to_name, "Nairobi CBD");
    assert.equal(Number(d.fare_minor), 10000);
    assert.equal(d.seats_left, 2);
    assert.equal(Number(d.fee_minor), 1000);
    assert.equal((await find(db, wanjiru, NGONG, NAKURU)).length, 0, "no route there");
    assert.equal((await find(db, sacco)).filter((f) => f.departure_id === departure).length, 0, "operators don't see their own");

    const key = "wanjiru-retry-1";
    const id = await book(db, wanjiru, departure, 0, 1, 2, false, key);
    assert.equal(await book(db, wanjiru, departure, 0, 1, 2, false, key), id, "a retry returns the same booking");
    assert.equal(await balance(db, wanjiru), 9000, "KSh 10 once");
    assert.equal(await balance(db, sacco), 9000);
    const t = await ticket(db, wanjiru, id);
    assert.equal(t.status, "confirmed");
    assert.equal(Number(t.total_minor), 10000, "2 seats Ngong to Karen at KSh 50");
    assert.equal(t.operator_phone, "254711000050");
    assert.equal(t.crew_phone, "254722000111");
    assert.equal(t.plate, "KCB111A");
    assert.match(t.reference, /^[0-9A-F]{6}$/);
    assert.equal(t.can_cancel, true);
    assert.equal((await ticket(db, sacco, id)).passenger_phone, "254711000060");
    assert.equal(await asUser(db, akinyi, () => rows(db, `select * from public.transit_ticket($1)`, [id])).then((r) => r.length), 0);
    const notice = await one<{ kind: string }>(db, `select kind from public.notifications where user_id = $1 order by created_at desc limit 1`, [sacco]);
    assert.equal(notice.kind, "transit_booked");
  });

  test("seats are counted per section: a seat freed at Karen is sold again, but the full route is now full", async () => {
    assert.equal((await one<{ n: number }>(db, `select public.transit_seats_left($1, 1, 3) n`, [departure])).n, 2);
    assert.equal((await one<{ n: number }>(db, `select public.transit_seats_left($1, 0, 3) n`, [departure])).n, 0);
    const otienoId = await book(db, otieno, departure, 1, 3, 2);
    assert.ok(otienoId);
    const full = await errorOf(book(db, akinyi, departure, 0, 3));
    assert.equal(full.hint, "seats_gone");
    assert.equal(await balance(db, akinyi), 10000, "nothing charged");
    assert.equal((await find(db, akinyi)).filter((f) => f.departure_id === departure).length, 0, "full departures are hidden");
    await assert.rejects(book(db, akinyi, departure, 0, 1, 5), /1 to 4 seats/);
  });

  test("an operator short of the fee: nobody is charged unless the passenger pays both", async () => {
    const r = await route(db, broke);
    const v = await psv(db, broke, "matatu", "kce 444d", 14);
    const leaves = minutesFromNow(120);
    await post(db, broke, r, v, leaves, 10);
    const dep = (await one<{ id: string }>(db, `select id from public.transit_departures where vehicle_id = $1`, [v])).id;
    const d = (await find(db, akinyi, NGONG, CBD, nairobiDay(leaves))).find((f) => f.departure_id === dep)!;
    assert.equal(d.operator_fee_ready, false);
    const short = await errorOf(book(db, akinyi, dep, 0, 3));
    assert.equal(short.hint, "other_short");
    assert.equal(await balance(db, akinyi), 10000);
    assert.equal((await rows(db, `select 1 from public.transit_bookings where departure_id = $1`, [dep])).length, 0, "no booking left behind");
    await book(db, akinyi, dep, 0, 3, 1, true);
    assert.equal(await balance(db, akinyi), 8000, "paid both fees");
    assert.equal(await balance(db, broke), 0);
  });

  test("a passenger who cancels keeps no fee back; the operator's comes back", async () => {
    const before = await balance(db, sacco);
    const r = await rows<{ id: string }>(db, `select id from public.transit_bookings where passenger_id = $1 and departure_id = $2`, [otieno, departure]);
    await asUser(db, otieno, () => db.query(`select public.cancel_transit_booking($1, 'Plans changed')`, [r[0].id]));
    assert.equal(await balance(db, otieno), 9000);
    assert.equal(await balance(db, sacco), before + 1000);
    assert.equal((await ticket(db, otieno, r[0].id)).operator_phone, null, "numbers hidden after cancelling");
    assert.equal((await one<{ n: number }>(db, `select public.transit_seats_left($1, 1, 3) n`, [departure])).n, 2, "seats are free again");
  });

  test("the crew checks passengers in, marks no-shows only after boarding time, and moves the departure on", async () => {
    const [w] = await rows<{ id: string }>(db, `select id from public.transit_bookings where passenger_id = $1 and departure_id = $2`, [wanjiru, departure]);
    await assert.rejects(asUser(db, sacco, () => db.query(`select public.mark_transit_booking($1, 'no_show')`, [w.id])), /Wait until boarding time/);
    await asUser(db, sacco, () => db.query(`select public.mark_transit_booking($1, 'boarded')`, [w.id]));
    await assert.rejects(asUser(db, wanjiru, () => db.query(`select public.mark_transit_booking($1, 'boarded')`, [w.id])), /not found/);
    const manifest = await asUser(db, sacco, () => rows<{ passenger_name: string; status: string }>(db, `select * from public.transit_manifest($1)`, [departure]));
    assert.deepEqual(manifest.map((m) => [m.passenger_name, m.status]), [["Wanjiru", "boarded"], ["Otieno", "cancelled_by_passenger"]]);
    await assert.rejects(asUser(db, sacco, () => db.query(`select public.advance_transit_departure($1, 'completed')`, [departure])), /hasn't left yet/);
    // Time passes: the departure is now leaving.
    await db.query(`update public.transit_departures set departs_at = now() - interval '1 minute', arrives_at = now() + interval '54 minutes',
                    busy_until = now() + interval '64 minutes' where id = $1`, [departure]);
    await db.query(`update public.transit_bookings set board_at = now() - interval '1 minute' where departure_id = $1`, [departure]);
    await asUser(db, sacco, () => db.query(`select public.advance_transit_departure($1, 'departed')`, [departure]));
    await assert.rejects(asUser(db, wanjiru, () => db.query(`select public.cancel_transit_booking($1, null)`, [w.id])), /can no longer be cancelled/);
  });

  test("an operator who cancels a departure refunds every passenger, and it counts once against them", async () => {
    const dep = (await one<{ id: string }>(db, `select id from public.transit_departures where vehicle_id = $1 order by departs_at limit 1`, [m33])).id;
    for (const p of [wanjiru, otieno, akinyi]) await book(db, p, dep, 0, 3);
    const wBefore = await balance(db, wanjiru);
    await assert.rejects(asUser(db, sacco, () => db.query(`select public.cancel_transit_departure($1, '')`, [dep])), /why/);
    const n = await asUser(db, sacco, async () => (await one<{ n: number }>(db, `select public.cancel_transit_departure($1, 'Vehicle broke down') n`, [dep])).n);
    assert.equal(n, 3);
    assert.equal(await balance(db, wanjiru), wBefore + 1000, "the passenger's fee came back");
    const signals = await rows<{ context: string }>(db, `select context from public.abuse_signals where user_id = $1 and rule = 'cancel_after_reveal'`, [sacco]);
    assert.deepEqual(signals.map((s) => s.context), ["departure"]);
    const told = await rows(db, `select 1 from public.notifications where kind = 'transit_cancelled' and data ->> 'reason' = 'Vehicle broke down'`);
    assert.equal(told.length, 3);
    const mine = await asUser(db, akinyi, () => rows<{ status: string }>(db, `select * from public.my_transit_tickets()`));
    assert.ok(mine.some((m) => m.status === "cancelled_by_operator"));
  });

  test("restricted passengers can't book and restricted operators can't post", async () => {
    const dep = (await one<{ id: string }>(db,
      `select id from public.transit_departures where vehicle_id = $1 and status = 'scheduled' order by departs_at limit 1`, [m33])).id;
    await db.query(`insert into public.abuse_cases (user_id, rule, status, restricted_until, decision_note) values ($1, 'number_share', 'restricted', now() + interval '1 day', 'test')`, [akinyi]);
    assert.equal((await errorOf(book(db, akinyi, dep, 0, 3))).hint, "restricted");
    await db.query(`insert into public.abuse_cases (user_id, rule, status, restricted_until, decision_note) values ($1, 'number_share', 'restricted', now() + interval '1 day', 'test')`, [broke]);
    assert.equal((await errorOf(route(db, broke))).hint, "restricted");
    const routes = await asUser(db, sacco, () => rows<{ name: string; upcoming: number }>(db, `select * from public.my_transit_routes()`));
    assert.equal(routes.length, 2, JSON.stringify(routes));
    const deps = await asUser(db, sacco, () => rows<{ passengers: number }>(db, `select * from public.my_transit_departures()`));
    assert.equal(deps.length, 4, JSON.stringify(deps));
  });
  test("a bus company can add its own booking link to a route; passengers see it in search", async () => {
    const link = (who: string, url: string) =>
      asUser(db, who, async () => (await one<{ u: string | null }>(db, `select public.set_transit_booking_link($1, $2) u`, [r111, url])).u);
    await assert.rejects(link(sacco, "http://ngongline.co.ke/book"), /https/);
    await assert.rejects(link(sacco, "https://not a site"), /does not look right/);
    await assert.rejects(link(wanjiru, "https://ngongline.co.ke/book"), /Route not found/, "only the route's operator");
    assert.equal(await link(sacco, "  https://ngongline.co.ke/book?route=111 "), "https://ngongline.co.ke/book?route=111");
    const ours = async () => (await find(db, wanjiru, NGONG, CBD, nairobiDay(minutesFromNow(60 * 20))) as unknown as { route_id: string; booking_url: string | null }[]).filter((f) => f.route_id === r111);
    await post(db, sacco, r111, m14, minutesFromNow(60 * 20), 14);
    const found = await ours();
    assert.ok(found.length > 0, "route 111 has a departure to find");
    assert.ok(found.every((f) => f.booking_url === "https://ngongline.co.ke/book?route=111"));
    const mine = await asUser(db, sacco, () => rows<{ booking_url: string | null }>(db, `select * from public.my_transit_routes()`));
    assert.ok(mine.some((r) => r.booking_url === "https://ngongline.co.ke/book?route=111"));

    // Opening the link: the company pays KSh 5 per click, booked or not; the passenger pays nothing.
    const open = (who: string) => asUser(db, who, async () => (await one<{ u: string }>(db, `select public.open_transit_booking_link($1) u`, [r111])).u);
    const [sBefore, wBefore] = [await balance(db, sacco), await balance(db, wanjiru)];
    assert.equal(await open(wanjiru), "https://ngongline.co.ke/book?route=111");
    await open(wanjiru);
    assert.equal(await balance(db, sacco), sBefore - 500, "a double tap within 10 minutes is one click");
    assert.equal(await balance(db, wanjiru), wBefore, "the passenger pays nothing");
    await db.query(`update public.transit_link_opens set opened_at = now() - interval '11 minutes' where passenger_id = $1`, [wanjiru]);
    await open(wanjiru);
    assert.equal(await balance(db, sacco), sBefore - 1000, "clicking again later is another KSh 5");
    await open(otieno);
    assert.equal(await balance(db, sacco), sBefore - 1500, "every passenger's click is charged");

    // The company sees who keeps clicking without buying, and can block them.
    const clicks = await asUser(db, sacco, () => rows<{ passenger_id: string; contact: string; clicks: number; cost_minor: string; tickets: number; blocked: boolean }>(db,
      `select * from public.my_transit_link_clicks(30)`));
    const w = clicks.find((x) => x.passenger_id === wanjiru)!;
    assert.deepEqual([w.clicks, Number(w.cost_minor), w.blocked], [2, 1000, false]);
    assert.equal(w.contact, "0711 *** 060", "the contact is masked");
    assert.equal((await asUser(db, wanjiru, () => rows(db, `select * from public.my_transit_link_clicks(30)`))).length, 0, "only the company sees its clicks");
    await asUser(db, sacco, () => db.query(`insert into public.user_blocks (blocker_id, blocked_id) values ($1, $2)`, [sacco, wanjiru]));
    await assert.rejects(open(wanjiru), /isn't available/);
    assert.equal(await balance(db, sacco), sBefore - 1500, "a blocked passenger costs nothing");
    assert.equal((await asUser(db, sacco, () => rows<{ passenger_id: string; blocked: boolean }>(db, `select * from public.my_transit_link_clicks(30)`)))
      .find((x) => x.passenger_id === wanjiru)!.blocked, true);
    await asUser(db, sacco, () => db.query(`delete from public.user_blocks where blocker_id = $1 and blocked_id = $2`, [sacco, wanjiru]));

    // A company that can't cover the KSh 5: the link disappears from searches and can't be opened.
    await db.query(`update public.wallets set balance_minor = 400 where user_id = $1`, [sacco]);
    assert.ok((await ours()).every((f) => f.booking_url === null), "hidden while the company is short");
    assert.equal((await errorOf(open(akinyi))).hint, "operator_short");
    await db.query(`update public.wallets set balance_minor = 100000 where user_id = $1`, [sacco]);

    const income = await asUser(db, owner, () => rows<{ service: string; connections: string; net_minor: string }>(db,
      `select * from public.fee_revenue(now() - interval '1 hour', now() + interval '1 hour')`));
    assert.deepEqual(income.filter((r) => r.service === "booking_link").map((r) => [Number(r.connections), Number(r.net_minor)]), [[3, 1500]]);
    const daily = await asUser(db, owner, () => rows<{ net_minor: string }>(db, `select * from public.fee_revenue_daily(1)`));
    assert.ok(Number(daily[0].net_minor) >= 1500, "daily income counts link fees too");

    assert.equal(await link(sacco, ""), null, "clearing the link");
    assert.ok((await ours()).every((f) => f.booking_url === null));
  });
});
