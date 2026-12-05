import { describe, test, before } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createAuthUser, freshDb, makeOwner } from "./helpers/db.ts";
import { one, rows } from "./helpers/rides.ts";

const MATUU_GARAGE = { name: "Matuu stage", lat: -1.1530, lng: 37.5360 };
const YATTA_ROAD = { name: "Yatta road", lat: -1.2000, lng: 37.5000 }; // about 6.6 km from the garage
const GARISSA = { name: "Garissa", lat: -0.4532, lng: 39.6461 }; // far away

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

type Seen = { request_id: string; category: string; note: string | null; distance_m: number; listing_id: string;
  match_fee_minor: string; my_offer: string | null; requester_phone: string | null; requester_name: string };
type Mine = { request_id: string; status: string; offer_id: string | null; offer_status: string | null; listing_name: string | null;
  paid_listing: boolean | null; phone: string | null };

describe("road help requests: people in trouble ask, businesses offer, both pay on the match", () => {
  let db: PGlite;
  let owner: string, paidGarage: string, unpaidGarage: string, farGarage: string, towing: string, stranded: string, brokeGarage: string;
  let paidList: string, unpaidList: string, brokeList: string;
  const save = (who: string, name: string, phone: string, at = MATUU_GARAGE, category = "mechanic") =>
    asUser(db, who, async () => (await one<{ id: string }>(db,
      `select public.save_road_help_listing(null, $1, $2, $3, null, $4, $5, $6, null, null) id`,
      [category, name, phone, at.name, at.lat, at.lng])).id);
  const ask = (who: string, category = "mechanic", note = "Engine won't start, near the bridge") =>
    asUser(db, who, async () => (await one<{ id: string }>(db,
      `select public.request_road_help($1, $2, $3, 'Yatta road bridge', $4) id`, [category, YATTA_ROAD.lat, YATTA_ROAD.lng, note])).id);
  const seen = (who: string) => asUser(db, who, () => rows<Seen>(db, `select * from public.road_help_requests_near(50)`));
  const offer = (who: string, req: string, listing: string) =>
    asUser(db, who, async () => (await one<{ id: string }>(db, `select public.offer_road_help($1, $2) id`, [req, listing])).id);
  const mine = (who: string) => asUser(db, who, () => rows<Mine>(db, `select * from public.my_road_help_request()`));
  const accept = (who: string, offerId: string) => asUser(db, who, () => db.query(`select public.accept_road_help_offer($1)`, [offerId]));

  before(async () => {
    db = await freshDb();
    owner = await createAuthUser(db, { name: "Owner", email: "owner@example.com" });
    paidGarage = await createAuthUser(db, { name: "Mutua Motors", phone: "254711000070" });
    unpaidGarage = await createAuthUser(db, { name: "Kioko Garage", phone: "254711000071" });
    farGarage = await createAuthUser(db, { name: "Garissa Garage", phone: "254711000072" });
    towing = await createAuthUser(db, { name: "Yatta Towing", phone: "254711000073" });
    stranded = await createAuthUser(db, { name: "Stranded driver", phone: "254711000074" });
    brokeGarage = await createAuthUser(db, { name: "Empty Wallet Garage", phone: "254711000075" });
    await makeOwner(db, owner);
    await asUser(db, owner, () => db.query(`select public.set_fee_settings(true, null, null)`));
    for (const u of [paidGarage, unpaidGarage, farGarage, towing, stranded]) await topUp(db, u, 300);

    paidList = await save(paidGarage, "Mutua Motors", "0712 345 678");
    await asUser(db, paidGarage, () => db.query(`select public.pay_road_help_listing($1)`, [paidList]));
    unpaidList = await save(unpaidGarage, "Kioko Garage", "0722 000 333");
    await save(farGarage, "Garissa Garage", "0733 000 444", GARISSA);
    await save(towing, "Yatta Towing", "0744 000 555", MATUU_GARAGE, "towing");
    brokeList = await save(brokeGarage, "Empty Wallet Garage", "0755 000 666");
  });

  test("asking tells nearby businesses of that kind only, paid or not", async () => {
    const req = await ask(stranded);
    const told = await rows<{ user_id: string }>(db,
      `select user_id from public.notifications where kind = 'road_help_requested' and data->>'road_help_request_id' = $1`, [req]);
    assert.deepEqual(told.map((t) => t.user_id).sort(), [paidGarage, unpaidGarage, brokeGarage].sort(), "not towing, not far away");

    const forPaid = await seen(paidGarage);
    assert.equal(forPaid.length, 1);
    assert.equal(forPaid[0].note, "Engine won't start, near the bridge");
    assert.equal(Number(forPaid[0].match_fee_minor), 0, "a paid listing matches for free");
    assert.equal(forPaid[0].requester_phone, null, "no number before the match");
    assert.ok(forPaid[0].distance_m > 6000 && forPaid[0].distance_m < 7500);
    assert.equal(Number((await seen(unpaidGarage))[0].match_fee_minor), 2000, "an unpaid listing pays KSh 20 per match");
    assert.equal((await seen(towing)).length, 0, "different kind of help");
    assert.equal((await seen(farGarage)).length, 0, "too far");
    assert.equal((await seen(stranded)).length, 0, "not your own");
  });

  test("businesses offer; one that would pay but can't is told to top up first", async () => {
    const [req] = (await mine(stranded)).map((m) => m.request_id);
    const e = await errorOf(offer(brokeGarage, req, brokeList));
    assert.equal(e.hint, "fee_short");
    await offer(paidGarage, req, paidList);
    await offer(unpaidGarage, req, unpaidList);
    await assert.rejects(offer(unpaidGarage, req, unpaidList), /already offered/);
    const offers = await mine(stranded);
    assert.deepEqual(offers.map((o) => [o.listing_name, o.offer_status, o.phone]).sort(),
      [["Kioko Garage", "offered", null], ["Mutua Motors", "offered", null]]);
    const pinged = await rows(db, `select 1 from public.notifications where user_id = $1 and kind = 'road_help_offered'`, [stranded]);
    assert.equal(pinged.length, 2);
  });

  test("choosing an unpaid business: both pay KSh 20, numbers are shared, the rest are not chosen", async () => {
    const offers = await mine(stranded);
    const kioko = offers.find((o) => o.listing_name === "Kioko Garage")!;
    const [s0, k0, m0] = [await balance(db, stranded), await balance(db, unpaidGarage), await balance(db, paidGarage)];
    await accept(stranded, kioko.offer_id!);
    assert.equal(s0 - (await balance(db, stranded)), 2000, "the person pays KSh 20");
    assert.equal(k0 - (await balance(db, unpaidGarage)), 2000, "the unpaid business pays KSh 20");
    assert.equal(m0, await balance(db, paidGarage), "the other business pays nothing");

    const after = await mine(stranded);
    assert.equal(after.length, 1, "only the chosen business is left");
    assert.deepEqual([after[0].status, after[0].offer_status, after[0].phone], ["matched", "accepted", "254722000333"]);
    const forKioko = (await seen(unpaidGarage))[0];
    assert.deepEqual([forKioko.my_offer, forKioko.requester_phone], ["accepted", "254711000074"]);
    assert.equal((await seen(paidGarage)).length, 0, "closed for everyone else");
    const told = await one<{ data: { phone: string } }>(db,
      `select data from public.notifications where user_id = $1 and kind = 'road_help_matched'`, [unpaidGarage]);
    assert.equal(told.data.phone, "254711000074");

    const open = await asUser(db, stranded, () => one<{ unlocked_until: string | null }>(db, `select * from public.road_help_access()`));
    assert.ok(open.unlocked_until, "the KSh 20 also opens the directory's contacts for 24 hours");
    const income = await asUser(db, owner, () => rows<{ service: string; net_minor: string }>(db,
      `select service, net_minor from public.fee_revenue(now() - interval '1 hour', now() + interval '1 hour') where service like 'road_help%'`));
    assert.deepEqual(income.map((x) => [x.service, Number(x.net_minor)]),
      [["road_help_contacts", 2000], ["road_help_listing", 10000], ["road_help_match", 2000]]);
  });

  test("within 24 hours the person doesn't pay again; a paid business never pays", async () => {
    const req = await ask(stranded, "mechanic", "Flat battery now");
    const o = await offer(paidGarage, req, paidList);
    const [s0, m0] = [await balance(db, stranded), await balance(db, paidGarage)];
    await accept(stranded, o);
    assert.equal(await balance(db, stranded), s0, "already paid today");
    assert.equal(await balance(db, paidGarage), m0, "listing is paid for the month");
  });

  test("both or neither: if the business can't pay, nobody is charged", async () => {
    const poorGarage = await createAuthUser(db, { name: "Spent Garage", phone: "254711000076" });
    await topUp(db, poorGarage, 20);
    const poorList = await save(poorGarage, "Spent Garage", "0766 000 777");
    const someone = await createAuthUser(db, { name: "Another driver", phone: "254711000077" });
    await topUp(db, someone, 100);
    const req = await ask(someone);
    const o = await offer(poorGarage, req, poorList);
    await db.query(`select public.wallet_post($1, 'connection_fee', -1000, 'TST', 'test spend')`, [poorGarage]);
    const before = await balance(db, someone);
    const e = await errorOf(accept(someone, o));
    assert.equal(e.hint, "provider_short");
    assert.equal(await balance(db, someone), before, "the person isn't charged");
    assert.equal((await mine(someone))[0].status, "open", "the request stays open for other offers");
  });

  test("cancelling, taking back an offer, and strangers can't accept", async () => {
    const other = await createAuthUser(db, { name: "Nosy", phone: "254711000078" });
    const req = await ask(other, "towing", "Lorry stuck in mud");
    const towList = (await one<{ id: string }>(db, `select id from public.road_help_listings where owner_id = $1`, [towing])).id;
    const o = await offer(towing, req, towList);
    await assert.rejects(accept(stranded, o), /Offer not found/);
    await asUser(db, towing, () => db.query(`select public.withdraw_road_help_offer($1)`, [req]));
    await assert.rejects(accept(other, o), /taken back/);
    await asUser(db, other, () => db.query(`select public.cancel_road_help_request($1)`, [req]));
    assert.equal((await mine(other)).length, 0);
    assert.equal((await seen(towing)).length, 0);
    await assert.rejects(offer(towing, req, towList), /no longer open/);
  });

  test("nobody reads other people's requests or writes offers directly", async () => {
    await asUser(db, farGarage, async () => {
      assert.equal((await rows(db, `select * from public.road_help_requests`)).length, 0);
      await assert.rejects(db.query(`insert into public.road_help_offers (request_id, listing_id, provider_id)
        select id, $1, $2 from public.road_help_requests limit 1`, [paidList, farGarage]));
    });
  });
});
