import { describe, test, before } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createAuthUser, freshDb, makeOwner } from "./helpers/db.ts";
import { approve, one, rows } from "./helpers/rides.ts";

// Places used below. Nairobi to Nakuru is about 120 km in a straight line.
const INDUSTRIAL_AREA = { name: "Industrial Area", lat: -1.3080, lng: 36.8510 };
const WESTLANDS = { name: "Westlands", lat: -1.2676, lng: 36.8108 };
const NAKURU = { name: "Nakuru", lat: -0.3031, lng: 36.0800 };
const ELDORET = { name: "Eldoret", lat: 0.5143, lng: 35.2698 };
const MOMBASA = { name: "Mombasa", lat: -4.0435, lng: 39.6682 };

type Detail = { request_id: string; status: string; quote_id: string | null; amount_minor: string | null; last_offer_by: string | null;
  provider_name: string | null; capacity_kg: number | null; per_km_minor: string | null; suggested_minor: string | null;
  on_the_way: boolean | null; job_id: string | null };
type Open = { request_id: string; suggested: { total_minor: number; distance_minor: number; weight_minor: number; loading_minor: number };
  vehicle_id: string; on_the_way: boolean; my_quote_id: string | null; distance_m: number };
type Job = { job_id: string; status: string; my_role: string; agreed_minor: string; owner_phone: string; provider_phone: string;
  plate: string; can_rate: boolean };

async function truck(db: PGlite, owner: string, category: string, plate: string, capacityKg: number | null) {
  return asUser(db, owner, async () => (await one<{ id: string }>(db,
    `insert into public.vehicles (owner_id, category, make, model, colour, plate, seats, capacity_kg)
     values ($1, $2, 'Isuzu', 'FRR', 'White', $3, 2, $4) returning id`, [owner, category, plate, capacityKg])).id);
}
const profile = (db: PGlite, who: string, base = INDUSTRIAL_AREA, perKm = 100, perTonne = 500, minimum = 3000, loading = 1000, reachKm = 100) =>
  asUser(db, who, () => db.query(`select public.set_cargo_profile($1, $2, $3, $4, $5, $6, $7, $8, 0, null, true)`,
    [base.name, base.lat, base.lng, reachKm, perKm * 100, perTonne * 100, minimum * 100, loading * 100]));
const ask = (db: PGlite, owner: string, o: { kg?: number; to?: typeof NAKURU; from?: typeof WESTLANDS; loading?: boolean; ready?: Date } = {}) =>
  asUser(db, owner, async () => (await one<{ id: string }>(db,
    `select public.request_cargo('building_materials', '60 bags of cement', $1, null, null, null, $2, $3, $4, $5, 'Gate B',
                                 $6, $7, $8, $9, $10) id`,
    [o.kg ?? 3000, o.loading ?? true, (o.from ?? WESTLANDS).name, (o.from ?? WESTLANDS).lat, (o.from ?? WESTLANDS).lng,
     (o.to ?? NAKURU).name, (o.to ?? NAKURU).lat, (o.to ?? NAKURU).lng, (o.ready ?? new Date()).toISOString(), `c-${Math.random()}`])).id);
const openFor = (db: PGlite, who: string) => asUser(db, who, () => rows<Open>(db, `select * from public.open_cargo_requests()`));
const quote = (db: PGlite, who: string, req: string, vehicle: string, shillings: number) =>
  asUser(db, who, async () => (await one<{ id: string }>(db, `select public.send_cargo_quote($1, $2, $3, null) id`, [req, vehicle, shillings * 100])).id);
const counter = (db: PGlite, who: string, q: string, shillings: number) =>
  asUser(db, who, () => db.query(`select public.cargo_counter_offer($1, $2, null)`, [q, shillings * 100]));
const accept = (db: PGlite, who: string, q: string, payBoth = false) =>
  asUser(db, who, async () => (await one<{ id: string }>(db, `select public.accept_cargo_offer($1, $2) id`, [q, payBoth])).id);
const details = (db: PGlite, who: string, req: string) => asUser(db, who, () => rows<Detail>(db, `select * from public.cargo_request_details($1)`, [req]));
const job = (db: PGlite, who: string, id: string) => asUser(db, who, () => one<Job>(db, `select * from public.cargo_job_details($1)`, [id]));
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

describe("cargo requests, quotes and jobs", () => {
  let db: PGlite;
  let owner: string, mwangi: string, achieng: string, kiprop: string, unchecked: string, shopkeeper: string, farmer: string;
  let mLorry: string, aCanter: string, aPickup: string, kTrailer: string, uLorry: string;

  before(async () => {
    db = await freshDb();
    owner = await createAuthUser(db, { name: "Owner", email: "owner@example.com" });
    mwangi = await createAuthUser(db, { name: "Mwangi Transporters", phone: "254711000030" });
    achieng = await createAuthUser(db, { name: "Achieng", phone: "254711000031" });
    kiprop = await createAuthUser(db, { name: "Kiprop", phone: "254711000032" });
    unchecked = await createAuthUser(db, { name: "Unchecked", phone: "254711000033" });
    shopkeeper = await createAuthUser(db, { name: "Halima Hardware", phone: "254711000040" });
    farmer = await createAuthUser(db, { name: "Njoroge", phone: "254711000041" });
    await makeOwner(db, owner);
    for (const p of [mwangi, achieng, kiprop]) {
      await approve(db, owner, p, "identity");
      await approve(db, owner, p, "carry_cargo_for_hire");
    }
    mLorry = await truck(db, mwangi, "lorry", "kcx 101a", 10000);
    aCanter = await truck(db, achieng, "light_truck", "kcy 202b", 3500);
    aPickup = await truck(db, achieng, "pickup", "kcz 303c", 1000);
    kTrailer = await truck(db, kiprop, "trailer", "kda 404d", 28000);
    uLorry = await truck(db, unchecked, "lorry", "kdb 505e", 10000);
    await asUser(db, owner, () => db.query(`select public.set_fee_settings(true, null, null)`));
    for (const u of [mwangi, achieng, kiprop, shopkeeper, farmer]) await topUp(db, u, 100);
  });

  test("transporters set a base and rates; trucks need a capacity and can't take passenger rides", async () => {
    const noCapacity = await createAuthUser(db, { name: "No Capacity", phone: "254711000034" });
    await truck(db, noCapacity, "lorry", "kdc 606f", null);
    await assert.rejects(profile(db, noCapacity), /carrying capacity/);
    await profile(db, mwangi, INDUSTRIAL_AREA, 100, 500, 3000, 1000);
    await profile(db, achieng, INDUSTRIAL_AREA, 80, 400, 2500, 800);
    // Kiprop is based in Eldoret, far outside Nairobi, so only a return trip brings Nairobi loads to him.
    await profile(db, kiprop, ELDORET, 150, 300, 8000, 0);
    await profile(db, unchecked, INDUSTRIAL_AREA);

    await approve(db, owner, achieng, "drive_commercial_passengers");
    await assert.rejects(asUser(db, achieng, () => db.query(`select public.go_online($1, $2, $3, null)`, [aCanter, WESTLANDS.lat, WESTLANDS.lng])),
      /can't take passenger rides/);
    await assert.rejects(asUser(db, achieng, () => db.query(`insert into public.vehicles (owner_id, category, make, model, colour, plate, seats, capacity_kg)
      values ($1, 'lorry', 'x', 'y', 'z', 'KDE707G', 2, 70000)`, [achieng])), /check constraint/);
  });

  test("the suggested price is worked out openly from the transporter's rates", async () => {
    const parts = await one<{ p: { distance_minor: number; weight_minor: number; loading_minor: number; total_minor: number } }>(db,
      `select public.cargo_price('{"per_km_minor":10000,"per_tonne_minor":50000,"minimum_minor":300000,"loading_minor":100000}', 120000, 3000, true) p`);
    // 120 km × KSh 100 + 3 t × KSh 500 + KSh 1,000 loading = KSh 14,500
    assert.deepEqual(parts.p, { distance_minor: 1200000, weight_minor: 150000, loading_minor: 100000, minimum_minor: 300000, total_minor: 1450000 } as never);
    const small = await one<{ p: { total_minor: number } }>(db,
      `select public.cargo_price('{"per_km_minor":10000,"per_tonne_minor":50000,"minimum_minor":300000,"loading_minor":100000}', 5000, 100, false) p`);
    assert.equal(small.p.total_minor, 300000, "never below the minimum");
  });

  test("a request reaches suitable transporters, with those already heading that way first", async () => {
    await asUser(db, kiprop, () => db.query(`select public.post_return_trip($1, $2, $3, $4, $5, $6, $7, (now() at time zone 'Africa/Nairobi')::date, 20000)`,
      [kTrailer, INDUSTRIAL_AREA.name, INDUSTRIAL_AREA.lat, INDUSTRIAL_AREA.lng, NAKURU.name, NAKURU.lat, NAKURU.lng]));
    const req = await ask(db, shopkeeper, { kg: 3000 });
    const told = await rows<{ user_id: string; data: { on_the_way: boolean } }>(db,
      `select user_id, data from public.notifications where kind = 'cargo_requested' and data ->> 'cargo_request_id' = $1 order by id`, [req]);
    const ids = told.map((n) => n.user_id).sort();
    assert.deepEqual(ids, [achieng, kiprop, mwangi].sort(), "the unchecked transporter is not told");
    assert.equal(told.find((n) => n.user_id === kiprop)?.data.on_the_way, true);

    const m = (await openFor(db, mwangi)).find((r) => r.request_id === req)!;
    assert.equal(m.vehicle_id, mLorry);
    assert.ok(m.distance_m > 120000, "road distance is estimated above the straight line");
    const a = (await openFor(db, achieng)).find((r) => r.request_id === req)!;
    assert.equal(a.vehicle_id, aCanter, "the pickup is too small, the canter fits");
    const k = (await openFor(db, kiprop)).find((r) => r.request_id === req)!;
    assert.equal(k.on_the_way, true);
    assert.equal((await openFor(db, unchecked)).length, 0);
    const big = await ask(db, farmer, { kg: 5000, to: MOMBASA });
    assert.equal((await openFor(db, achieng)).some((r) => r.request_id === big), false, "5 t is over the canter's 3.5 t");
    await asUser(db, farmer, () => db.query(`select public.cancel_cargo_request($1)`, [big]));
  });

  test("scenario 9: three quotes, negotiation with one, agreement, KSh 10 from each side", async () => {
    const req = await ask(db, shopkeeper, { kg: 2000 });
    const qm = await quote(db, mwangi, req, mLorry, 16000);
    const qa = await quote(db, achieng, req, aCanter, 14000);
    const qk = await quote(db, kiprop, req, kTrailer, 15000);
    await assert.rejects(quote(db, achieng, req, aCanter, 13000), /already quoted/);
    await assert.rejects(quote(db, achieng, req, aPickup, 13000), /can't carry/);
    await assert.rejects(quote(db, unchecked, req, uLorry, 9000), /checks for carrying cargo/);

    const before = await details(db, shopkeeper, req);
    assert.deepEqual(before.map((d) => Number(d.amount_minor) / 100), [14000, 15000, 16000], "cheapest first, owner chooses");
    assert.equal(before.find((d) => d.quote_id === qk)?.on_the_way, true);
    assert.equal(before.find((d) => d.quote_id === qa)?.capacity_kg, 3500);
    assert.ok(!JSON.stringify(before).includes("254711000031"), "no phone numbers before agreement");

    await counter(db, shopkeeper, qm, 12000);
    await assert.rejects(counter(db, shopkeeper, qm, 11000), /Wait for the other person/);
    await assert.rejects(accept(db, shopkeeper, qm), /other person has to accept/);
    await counter(db, mwangi, qm, 13500);
    const [owner0, mwangi0] = [await balance(db, shopkeeper), await balance(db, mwangi)];
    const jobId = await accept(db, shopkeeper, qm);
    assert.equal(await accept(db, shopkeeper, qm), jobId, "a retry returns the same job and charges nothing more");

    assert.equal(await balance(db, shopkeeper), owner0 - 1000);
    assert.equal(await balance(db, mwangi), mwangi0 - 1000);
    assert.equal(Number((await one<{ n: string }>(db, `select count(*) n from public.wallet_entries where kind = 'connection_fee' and user_id in ($1, $2)`,
      [shopkeeper, mwangi])).n), 2);
    const states = await rows<{ id: string; status: string }>(db, `select id, status from public.cargo_quotes where request_id = $1`, [req]);
    assert.deepEqual(Object.fromEntries(states.map((s) => [s.id, s.status])), { [qm]: "agreed", [qa]: "lost", [qk]: "lost" });
    const history = await asUser(db, mwangi, () => rows<{ by_role: string; amount_minor: string }>(db, `select * from public.cargo_offer_history($1)`, [qm]));
    assert.deepEqual(history.map((h) => [h.by_role, Number(h.amount_minor) / 100]), [["provider", 16000], ["owner", 12000], ["provider", 13500]]);
    await assert.rejects(db.query(`delete from public.cargo_offers where quote_id = $1`, [qm]), /cannot be changed/);

    const j = await job(db, shopkeeper, jobId);
    assert.deepEqual([j.status, Number(j.agreed_minor) / 100, j.provider_phone, j.plate], ["agreed", 13500, "254711000030", "KCX101A"]);
    assert.equal((await job(db, mwangi, jobId)).owner_phone, "254711000040");
    assert.equal(await asUser(db, achieng, () => rows(db, `select * from public.cargo_job_details($1)`, [jobId])).then((r) => r.length), 0);
    const pts = await asUser(db, mwangi, () => one<{ pickup_name: string; dropoff_name: string; pickup_lat: number }>(db,
      `select * from public.trip_points('cargo_job', $1)`, [jobId]));
    assert.ok(pts.pickup_name && pts.dropoff_name && typeof pts.pickup_lat === "number", "the transporter can navigate to collection and delivery");
    assert.equal((await asUser(db, shopkeeper, () => rows(db, `select * from public.trip_points('cargo_job', $1)`, [jobId]))).length, 1);
    assert.equal((await asUser(db, achieng, () => rows(db, `select * from public.trip_points('cargo_job', $1)`, [jobId]))).length, 0);
    assert.equal(Number((await one<{ n: string }>(db, `select count(*) n from public.abuse_signals where rule = 'abandoned_negotiation'`)).n), 0,
      "losing to another transporter is not an abandoned negotiation");

    // Collected, delivered, then each side rates the other.
    await assert.rejects(asUser(db, shopkeeper, () => db.query(`select public.advance_cargo_job($1, 'collected')`, [jobId])), /Job not found/);
    await assert.rejects(asUser(db, mwangi, () => db.query(`select public.advance_cargo_job($1, 'delivered')`, [jobId])), /can't move/);
    await asUser(db, mwangi, () => db.query(`select public.advance_cargo_job($1, 'collected')`, [jobId]));
    await assert.rejects(asUser(db, shopkeeper, () => db.query(`select public.cancel_cargo_job($1, null)`, [jobId])), /already been collected/);
    await asUser(db, mwangi, () => db.query(`select public.advance_cargo_job($1, 'delivered')`, [jobId]));
    assert.equal((await job(db, shopkeeper, jobId)).can_rate, true);
    await asUser(db, shopkeeper, () => db.query(`select public.rate_cargo_job($1, 5, 'Careful with the bags')`, [jobId]));
    assert.equal((await job(db, shopkeeper, jobId)).can_rate, false);
    const kinds = await rows<{ kind: string }>(db, `select kind from public.notifications where user_id = $1 and kind like 'cargo_%' order by created_at`, [shopkeeper]);
    assert.ok(["cargo_quote_received", "cargo_countered", "cargo_collected", "cargo_delivered"].every((k) => kinds.some((x) => x.kind === k)));
  });

  test("a short wallet stops the agreement for both, and the other side can pay both fees", async () => {
    const broke = await createAuthUser(db, { name: "Wanjiku", phone: "254711000047" });
    await topUp(db, broke, 10);
    const req = await ask(db, broke, { kg: 500 });
    const q = await quote(db, achieng, req, aPickup, 3000);
    await asUser(db, owner, () => db.query(`select public.adjust_wallet($1, -500, 'Test: leave KSh 5')`, [broke]));
    const e = await errorOf(accept(db, broke, q));
    assert.equal(e.hint, "own_short");
    const before = await balance(db, achieng);
    const jobId = await accept(db, broke, q).catch(() => null);
    assert.equal(jobId, null);
    assert.equal(await balance(db, achieng), before, "nobody is charged");
    assert.equal((await one<{ status: string }>(db, `select status from public.cargo_requests where id = $1`, [req])).status, "open");

    // The transporter makes the last offer and the owner is still short: the transporter offers to pay both.
    await counter(db, broke, q, 2800);
    assert.equal((await errorOf(accept(db, achieng, q))).hint, "other_short");
    const id = await accept(db, achieng, q, true);
    assert.equal(await balance(db, achieng), before - 2000);
    assert.equal(await balance(db, broke), 500);

    // The transporter cancels before collecting: the owner paid nothing, the transporter gets nothing back.
    await asUser(db, achieng, () => db.query(`select public.cancel_cargo_job($1, 'Truck broke down')`, [id]));
    assert.equal(await balance(db, achieng), before - 2000);
    assert.equal((await job(db, broke, id)).status, "cancelled_by_provider");
  });

  test("the owner cancelling an agreed job returns the transporter's fee", async () => {
    const req = await ask(db, farmer, { kg: 800, from: INDUSTRIAL_AREA, to: WESTLANDS });
    const q = await quote(db, mwangi, req, mLorry, 4000);
    const id = await accept(db, farmer, q);
    const m0 = await balance(db, mwangi);
    await asUser(db, farmer, () => db.query(`select public.cancel_cargo_job($1, 'Changed my mind')`, [id]));
    assert.equal(await balance(db, mwangi), m0 + 1000);
    assert.ok(await one(db, `select 1 from public.notifications where user_id = $1 and kind = 'cargo_cancelled'`, [mwangi]));
  });

  test("chat before agreement hides numbers and counts towards the abuse checks", async () => {
    const req = await ask(db, farmer, { kg: 1000 });
    const q = await quote(db, achieng, req, aCanter, 9000);
    await asUser(db, farmer, () => db.query(`select public.send_cargo_message($1, $2)`, [q, "Call me 0722 123 456, it is maize, 10 bags"]));
    const msg = await asUser(db, achieng, () => one<{ body: string; hidden_numbers: boolean }>(db,
      `select body, hidden_numbers from public.cargo_messages where quote_id = $1`, [q]));
    assert.deepEqual([msg.body, msg.hidden_numbers], ["Call me [number hidden], it is maize, 10 bags", true]);
    assert.ok(await one(db, `select 1 from public.abuse_signals where user_id = $1 and rule = 'number_share' and context = 'cargo'`, [farmer]));
    assert.equal((await asUser(db, kiprop, () => rows(db, `select * from public.cargo_messages where quote_id = $1`, [q]))).length, 0);
    await asUser(db, achieng, () => db.query(`select public.mark_cargo_chat_read($1)`, [q]));
    await asUser(db, farmer, () => db.query(`select public.cancel_cargo_request($1)`, [req]));
    await assert.rejects(asUser(db, farmer, () => db.query(`select public.send_cargo_message($1, 'hello?')`, [q])), /has ended/);
  });

  test("requests last 24 hours; a counter-offer near the end gives two more hours", async () => {
    // Ready tomorrow, so not a right-now load (those close after 6 hours, tested below).
    const req = await ask(db, farmer, { kg: 500, ready: new Date(Date.now() + 20 * 3_600_000) });
    const r = await one<{ hours: number }>(db, `select round(extract(epoch from expires_at - created_at) / 3600) hours from public.cargo_requests where id = $1`, [req]);
    assert.equal(Number(r.hours), 24);
    const q = await quote(db, achieng, req, aPickup, 3000);
    await db.query(`update public.cargo_requests set expires_at = now() + interval '5 minutes' where id = $1`, [req]);
    await counter(db, farmer, q, 2500);
    const left = await one<{ m: number }>(db, `select extract(epoch from expires_at - now()) / 60 m from public.cargo_requests where id = $1`, [req]);
    assert.ok(Number(left.m) > 110);
    await db.query(`update public.cargo_requests set expires_at = now() - interval '1 second' where id = $1`, [req]);
    await assert.rejects(accept(db, achieng, q), /has ended/);
    assert.equal((await details(db, farmer, req))[0].status, "expired");
  });

  test("restricted accounts can't request or quote cargo; owners see only their own", async () => {
    await db.query(`insert into public.abuse_cases (user_id, rule, status, restricted_until, decision_note) values ($1, 'number_share', 'restricted', now() + interval '1 day', 'test')`, [farmer]);
    assert.equal((await errorOf(ask(db, farmer))).hint, "restricted");
    await db.query(`update public.abuse_cases set status = 'lifted', restricted_until = now() where user_id = $1`, [farmer]);
    const req = await ask(db, shopkeeper, { kg: 100 });
    assert.equal((await details(db, farmer, req)).length, 0);
    assert.equal((await asUser(db, farmer, () => rows(db, `select * from public.cargo_requests where id = $1`, [req]))).length, 0);
    const mine = await asUser(db, shopkeeper, () => rows<{ request_id: string; quotes: number }>(db, `select * from public.my_cargo_requests()`));
    assert.ok(mine.some((m) => m.request_id === req));
  });

  test("right now: a truck on the road with space is told about a load ready now, which closes after 6 hours", async () => {
    const otieno = await createAuthUser(db, { name: "Otieno Haulage", phone: "254711000037" });
    const trader = await createAuthUser(db, { name: "Wanjiru", phone: "254711000048" });
    await approve(db, owner, otieno, "identity");
    await approve(db, owner, otieno, "carry_cargo_for_hire");
    const oLorry = await truck(db, otieno, "lorry", "kdf 808h", 10000);
    // Based in Eldoret, far from Nairobi: only being on the road brings this load to him.
    await profile(db, otieno, ELDORET);
    const onRoad = (mins: number, kg: number) => asUser(db, otieno, async () => (await one<{ id: string }>(db,
      `select public.post_road_space($1, $2, $3, $4, $5, $6, $7, $8, $9) id`,
      [oLorry, WESTLANDS.name, WESTLANDS.lat, WESTLANDS.lng, NAKURU.name, NAKURU.lat, NAKURU.lng, mins, kg])).id);

    await assert.rejects(onRoad(200, 5000), /within 3 hours/);
    await assert.rejects(onRoad(0, 12000), /capacity/);
    await onRoad(30, 6000);
    const trip = await onRoad(0, 5000);
    const live = await rows<{ id: string; leaves_on: string; hours: string }>(db,
      `select id, leaves_on::text, round(extract(epoch from available_until - leaves_at) / 3600) hours
         from public.cargo_return_trips where vehicle_id = $1 and active`, [oLorry]);
    assert.deepEqual(live.map((x) => x.id), [trip], "a new on-the-road offer replaces the last one for that truck");
    assert.equal(Number(live[0].hours), 2);

    const spaceNow = (kg: number) => asUser(db, trader, async () => Number((await one<{ n: number }>(db,
      `select public.cargo_space_now($1, $2, $3, $4, $5) n`, [INDUSTRIAL_AREA.lat, INDUSTRIAL_AREA.lng, NAKURU.lat, NAKURU.lng, kg])).n));
    assert.equal(await spaceNow(3000), 1, "the sender sees one truck heading their way now");
    assert.equal(await spaceNow(8000), 0, "not enough space for 8 t");

    const now = await ask(db, trader, { kg: 3000, from: INDUSTRIAL_AREA });
    const told = await rows<{ user_id: string; data: { on_road_now: boolean; urgent: boolean } }>(db,
      `select user_id, data from public.notifications where kind = 'cargo_requested' and data ->> 'cargo_request_id' = $1 order by id`, [now]);
    // Everyone is told at once; ranking decides who makes the cut when more than 15 could take it.
    const o = told.find((n) => n.user_id === otieno);
    assert.ok(o, "the truck on the road is told although its base is far away");
    assert.equal(o.data.on_road_now, true);
    assert.equal(o.data.urgent, true);
    assert.equal(told.filter((n) => n.data.on_road_now).length, 1);
    const r = await one<{ urgent: boolean; hours: string }>(db,
      `select urgent, round(extract(epoch from expires_at - created_at) / 3600) hours from public.cargo_requests where id = $1`, [now]);
    assert.equal(r.urgent, true);
    assert.equal(Number(r.hours), 6);
    assert.ok((await openFor(db, otieno)).some((x) => x.request_id === now && x.on_the_way), "he can quote although it's beyond his reach");

    const later = await ask(db, trader, { kg: 3000, from: INDUSTRIAL_AREA, ready: new Date(Date.now() + 20 * 3_600_000) });
    const l = await one<{ urgent: boolean; on_road: string | null }>(db,
      `select r.urgent, (select n.data ->> 'on_road_now' from public.notifications n where n.kind = 'cargo_requested'
         and n.data ->> 'cargo_request_id' = r.id::text and n.user_id = $2) on_road from public.cargo_requests r where r.id = $1`, [later, otieno]);
    assert.equal(l.urgent, false, "a load ready tomorrow is not urgent");
    assert.equal(l.on_road, "false");

    // Two hours after leaving the offer lapses by itself.
    await db.query(`update public.cargo_return_trips set leaves_at = now() - interval '3 hours', available_until = now() - interval '1 hour' where id = $1`, [trip]);
    assert.equal(await spaceNow(3000), 0);
    await db.query(`select public.expire_cargo_requests()`);
    assert.equal((await one<{ active: boolean }>(db, `select active from public.cargo_return_trips where id = $1`, [trip])).active, false);
    for (const id of [now, later]) await asUser(db, trader, () => db.query(`select public.cancel_cargo_request($1)`, [id]));
  });
});
