import { describe, test, before } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createAuthUser, freshDb, makeOwner } from "./helpers/db.ts";
import { one, rows } from "./helpers/rides.ts";

// Matuu town and spots around it.
const MATUU = { name: "Matuu", lat: -1.1500, lng: 37.5333 };
const MATUU_GARAGE = { name: "Matuu stage", lat: -1.1530, lng: 37.5360 };
const YATTA_ROAD = { name: "Yatta road", lat: -1.2000, lng: 37.5000 }; // about 6.6 km away
const GARISSA = { name: "Garissa", lat: -0.4532, lng: 39.6461 }; // far away

type Near = { listing_id: string; name: string; distance_m: number; online: boolean; live_lat: number | null; phone: string | null; mine: boolean };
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

describe("road help", () => {
  let db: PGlite;
  let owner: string, garage: string, towing: string, stranded: string, broke: string;
  let gList: string, tList: string, farList: string;
  const save = (who: string, o: { id?: string; category?: string; name?: string; phone?: string; at?: typeof MATUU } = {}) =>
    asUser(db, who, async () => (await one<{ id: string }>(db,
      `select public.save_road_help_listing($1, $2, $3, $4, null, $5, $6, $7, 'Open 24 hours for breakdowns', 'Every day 6am-10pm') id`,
      [o.id ?? null, o.category ?? "mechanic", o.name ?? "Mutua Motors", o.phone ?? "0712 345 678",
       (o.at ?? MATUU_GARAGE).name, (o.at ?? MATUU_GARAGE).lat, (o.at ?? MATUU_GARAGE).lng])).id);
  const pay = (who: string, id: string) => asUser(db, who, () => db.query(`select public.pay_road_help_listing($1)`, [id]));
  const near = (who: string, at = YATTA_ROAD, category: string | null = null) =>
    asUser(db, who, () => rows<Near>(db, `select * from public.road_help_near($1, $2, $3, 50)`, [at.lat, at.lng, category]));

  before(async () => {
    db = await freshDb();
    owner = await createAuthUser(db, { name: "Owner", email: "owner@example.com" });
    garage = await createAuthUser(db, { name: "Mutua Motors", phone: "254711000060" });
    towing = await createAuthUser(db, { name: "Yatta Towing", phone: "254711000061" });
    stranded = await createAuthUser(db, { name: "Stranded driver", phone: "254711000062" });
    broke = await createAuthUser(db, { name: "No balance", phone: "254711000063" });
    await makeOwner(db, owner);
    await asUser(db, owner, () => db.query(`select public.set_fee_settings(true, null, null)`));
    for (const u of [garage, towing, stranded]) await topUp(db, u, 300);
  });

  test("a business lists itself, but shows only once its month is paid (KSh 100)", async () => {
    await assert.rejects(save(garage, { phone: "12345" }), /Kenyan mobile number/);
    await assert.rejects(save(garage, { category: "bar" }), /what kind of help/);
    gList = await save(garage);
    const stored = await one<{ phone: string }>(db, `select phone from public.road_help_listings where id = $1`, [gList]);
    assert.equal(stored.phone, "254712345678");
    assert.equal((await near(stranded)).length, 0, "unpaid listings are not shown");

    const before = await balance(db, garage);
    await pay(garage, gList);
    assert.equal(before - (await balance(db, garage)), 10000, "KSh 100 from the wallet");
    const until = await one<{ days: string }>(db, `select round(extract(epoch from paid_until - now()) / 86400) days from public.road_help_listings where id = $1`, [gList]);
    assert.equal(Number(until.days), 30);
    await pay(garage, gList);
    await assert.rejects(pay(garage, gList), /paid well ahead/, "about two months ahead at most");

    tList = await save(towing, { category: "towing", name: "Yatta Towing", phone: "+254 722 000 111", at: MATUU });
    await pay(towing, tList);
    farList = await save(towing, { category: "towing", name: "Garissa Towing", phone: "0722000112", at: GARISSA });
    await pay(towing, farList);
    const found = await near(stranded);
    assert.deepEqual(found.map((f) => f.listing_id).sort(), [gList, tList].sort(), "Garissa is beyond 50 km");
    assert.deepEqual((await near(stranded, YATTA_ROAD, "towing")).map((f) => f.listing_id), [tList]);
  });

  test("contacts stay hidden until the person pays KSh 20, once for 24 hours", async () => {
    assert.ok((await near(stranded)).every((f) => f.phone === null), "names and distance are free, phone numbers are not");
    assert.equal((await near(garage)).find((f) => f.listing_id === gList)?.phone, "254712345678", "a business sees its own number");

    assert.equal((await errorOf(asUser(db, broke, () => db.query(`select public.unlock_road_help()`)))).hint, "fee_short");
    const before = await balance(db, stranded);
    await asUser(db, stranded, () => db.query(`select public.unlock_road_help()`));
    await asUser(db, stranded, () => db.query(`select public.unlock_road_help()`));
    assert.equal(before - (await balance(db, stranded)), 2000, "charged once, not twice");
    const open = await near(stranded);
    assert.equal(open.find((f) => f.listing_id === tList)?.phone, "254722000111");
    const access = await asUser(db, stranded, () => one<{ unlocked_until: string | null; contacts_fee_minor: string }>(db, `select * from public.road_help_access()`));
    assert.ok(access.unlocked_until);
    assert.equal(Number(access.contacts_fee_minor), 2000);

    // A day later it costs KSh 20 again.
    await db.query(`update public.road_help_charges set valid_until = now() - interval '1 minute' where user_id = $1 and kind = 'contacts'`, [stranded]);
    assert.ok((await near(stranded)).every((f) => f.phone === null));
    await asUser(db, stranded, () => db.query(`select public.unlock_road_help()`));
    assert.equal(before - (await balance(db, stranded)), 4000);
  });

  test("online businesses show where they are now, and are measured from there", async () => {
    const offline = (await near(stranded)).find((f) => f.listing_id === tList)!;
    assert.equal(offline.online, false);
    assert.equal(offline.live_lat, null);
    await assert.rejects(asUser(db, towing, () => db.query(`select public.road_help_presence(true)`)), /location/);
    // The tow truck is right by the stranded driver.
    await asUser(db, towing, () => db.query(`select public.road_help_presence(true, $1, $2)`, [YATTA_ROAD.lat + 0.001, YATTA_ROAD.lng]));
    const live = (await near(stranded)).find((f) => f.listing_id === tList)!;
    assert.equal(live.online, true);
    assert.ok(live.distance_m < 200, `measured from the live spot (${live.distance_m} m)`);
    assert.equal((await near(stranded))[0].listing_id, tList, "nearest first");
    // A position older than 15 minutes falls back to the usual spot.
    await db.query(`update public.road_help_listings set live_at = now() - interval '20 minutes' where id = $1`, [tList]);
    assert.equal((await near(stranded)).find((f) => f.listing_id === tList)?.online, false);
    await asUser(db, towing, () => db.query(`select public.road_help_presence(false)`));
  });

  test("an unpaid month, a removed listing or an admin hide takes it off the list; income shows on reports", async () => {
    await db.query(`update public.road_help_listings set paid_until = now() - interval '1 minute' where id = $1`, [gList]);
    assert.equal((await near(stranded)).some((f) => f.listing_id === gList), false);
    await pay(garage, gList);
    assert.equal((await near(stranded)).some((f) => f.listing_id === gList), true, "paying again brings it back");

    await assert.rejects(asUser(db, stranded, () => db.query(`select public.admin_hide_road_help($1, true, 'fake')`, [gList])), /Administrators only/);
    await asUser(db, owner, () => db.query(`select public.admin_hide_road_help($1, true, 'fake')`, [gList]));
    assert.equal((await near(stranded)).some((f) => f.listing_id === gList), false);
    await asUser(db, owner, () => db.query(`select public.admin_hide_road_help($1, false, null)`, [gList]));

    await asUser(db, towing, () => db.query(`select public.remove_road_help_listing($1)`, [tList]));
    assert.equal((await near(stranded)).some((f) => f.listing_id === tList), false);
    assert.equal((await asUser(db, garage, () => rows(db, `select * from public.road_help_listings where id = $1`, [tList]))).length, 0,
      "businesses can't read each other's listings directly");

    const report = await asUser(db, owner, () => rows<{ service: string; connections: string; net_minor: string }>(db,
      `select * from public.fee_revenue(now() - interval '1 day', now() + interval '1 minute')`));
    const listing = report.find((r) => r.service === "road_help_listing")!;
    const contacts = report.find((r) => r.service === "road_help_contacts")!;
    assert.equal(Number(listing.net_minor), 5 * 10000);
    assert.equal(Number(contacts.net_minor), 2 * 2000);
  });

  test("while fees are off, listing and contacts are free", async () => {
    await asUser(db, owner, () => db.query(`select public.set_fee_settings(false, null, null)`));
    const free = await createAuthUser(db, { name: "Free", phone: "254711000064" });
    const id = await save(free, { name: "Free Fuel", category: "fuel" });
    await pay(free, id);
    await asUser(db, free, () => db.query(`select public.unlock_road_help()`));
    assert.equal(await balance(db, free), 0);
    assert.ok((await near(free)).find((f) => f.listing_id === gList)?.phone);
    await asUser(db, owner, () => db.query(`select public.set_fee_settings(true, null, null)`));
  });

  test("travellers find places to stop too: lodgings, hotels, food, chemists and more", async () => {
    await asUser(db, owner, () => db.query(`select public.set_fee_settings(false, null, null)`));
    const inn = await createAuthUser(db, { name: "Matuu Inn", phone: "254711000065" });
    const lodge = await save(inn, { name: "Matuu Inn", category: "lodging", phone: "0713 000 065" });
    await pay(inn, lodge);
    assert.deepEqual((await near(stranded, YATTA_ROAD, "lodging")).map((f) => f.listing_id), [lodge]);
    const kinds = ["hotel", "restaurant", "pharmacy", "police", "money", "shop", "car_wash", "parking", "rest_stop", "auto_electrician"];
    for (const [i, kind] of kinds.entries()) {
      const who = await createAuthUser(db, { name: `Owner ${i}`, phone: `2547120000${10 + i}` });
      await save(who, { name: `Matuu ${kind}`, category: kind, phone: "0713 000 065" });
    }
    // Ask for help stays for urgent help: a hotel isn't something businesses bid on.
    await assert.rejects(asUser(db, stranded, () => db.query(
      `select public.request_road_help('hotel', $1, $2, 'Yatta road', null)`, [YATTA_ROAD.lat, YATTA_ROAD.lng])), /kind of help/);
    await asUser(db, stranded, () => db.query(
      `select public.request_road_help('auto_electrician', $1, $2, 'Yatta road', 'Flat battery')`, [YATTA_ROAD.lat, YATTA_ROAD.lng]));
    await asUser(db, owner, () => db.query(`select public.set_fee_settings(true, null, null)`));
  });
});
