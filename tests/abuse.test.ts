import { describe, test, before } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createAuthUser, freshDb, makeOwner } from "./helpers/db.ts";
import { approve, one, rows } from "./helpers/rides.ts";

const WESTLANDS = { name: "Westlands", lat: -1.2676, lng: 36.8108 };
const KILIMANI = { name: "Kilimani", lat: -1.2921, lng: 36.7856 };

type Standing = { warnings: { level: number; rule: string }[]; case_id: string | null; case_status: string | null;
  restricted_until: string | null; decision_note: string | null; appeal_status: string | null; appeal_note: string | null; can_appeal: boolean };
type Case = { case_id: string; user_id: string; rule: string; status: string; appeal_status: string; warnings: number;
  signals: { rule: string; context: string; with: string | null }[] };

async function vehicle(db: PGlite, owner: string, plate: string) {
  return asUser(db, owner, async () => (await one<{ id: string }>(db,
    `insert into public.vehicles (owner_id, category, make, model, colour, plate, seats)
     values ($1, 'saloon', 'Toyota', 'Fielder', 'White', $2, 4) returning id`, [owner, plate])).id);
}
const online = (db: PGlite, driver: string, v: string) =>
  asUser(db, driver, () => db.query(`select public.go_online($1, $2, $3, null)`, [v, WESTLANDS.lat, WESTLANDS.lng]));
const requestRide = (db: PGlite, user: string) =>
  asUser(db, user, async () => (await one<{ id: string }>(db,
    `select public.request_ride('car', $1, $2, $3, null, $4, $5, $6, $7) id`,
    [WESTLANDS.name, WESTLANDS.lat, WESTLANDS.lng, KILIMANI.name, KILIMANI.lat, KILIMANI.lng, `k-${Math.random()}`])).id);
const accept = (db: PGlite, driver: string, ride: string) =>
  asUser(db, driver, () => db.query(`select public.accept_ride($1, false)`, [ride]));
const cancel = (db: PGlite, user: string, ride: string, reason: string | null = null) =>
  asUser(db, user, () => db.query(`select public.cancel_ride($1, $2)`, [ride, reason]));
const ask = (db: PGlite, user: string) =>
  asUser(db, user, async () => (await one<{ id: string }>(db,
    `select public.request_quotes('car', $1, $2, $3, null, $4, $5, $6, $7) id`,
    [WESTLANDS.name, WESTLANDS.lat, WESTLANDS.lng, KILIMANI.name, KILIMANI.lat, KILIMANI.lng, `q-${Math.random()}`])).id);
const quote = (db: PGlite, driver: string, req: string, shillings: number) =>
  asUser(db, driver, async () => (await one<{ id: string }>(db, `select public.send_quote($1, $2, null) id`, [req, shillings * 100])).id);
const counter = (db: PGlite, user: string, q: string, shillings: number) =>
  asUser(db, user, () => db.query(`select public.counter_offer($1, $2, null)`, [q, shillings * 100]));
const say = (db: PGlite, user: string, q: string, text: string) =>
  asUser(db, user, () => db.query(`select public.send_quote_message($1, $2)`, [q, text]));
const standing = (db: PGlite, user: string) => asUser(db, user, () => one<Standing>(db, `select * from public.my_account_standing()`));
const warnings = async (db: PGlite, user: string) =>
  (await rows<{ level: number; rule: string }>(db, `select level, rule from public.account_warnings where user_id = $1 order by created_at, level`, [user]));
const signals = async (db: PGlite, user: string, rule: string) =>
  Number((await one<{ n: string }>(db, `select count(*) n from public.abuse_signals where user_id = $1 and rule = $2`, [user, rule])).n);
const notices = async (db: PGlite, user: string, kind: string) =>
  rows<{ data: Record<string, unknown> }>(db, `select data from public.notifications where user_id = $1 and kind = $2 order by created_at`, [user, kind]);
async function errorOf(p: Promise<unknown>): Promise<{ message: string; hint?: string }> {
  try { await p; } catch (e) { return e as { message: string; hint?: string }; }
  throw new Error("expected an error");
}

describe("abuse checks, warnings, restrictions and appeals", () => {
  let db: PGlite;
  let owner: string, admin: string, reviewer: string, wanjiru: string, otieno: string, amina: string, brian: string, chao: string;
  let wCar: string, oCar: string;

  /** A quick ride that Wanjiru accepts and then `who` cancels. Returns the ride. */
  async function linkUpAndCancel(passenger: string, who: string, driver = wanjiru) {
    const ride = await requestRide(db, passenger);
    await accept(db, driver, ride);
    await cancel(db, who, ride);
    return ride;
  }

  before(async () => {
    db = await freshDb();
    owner = await createAuthUser(db, { name: "Owner", email: "owner@example.com" });
    admin = await createAuthUser(db, { name: "Admin", email: "admin@example.com" });
    reviewer = await createAuthUser(db, { name: "Reviewer", email: "reviewer@example.com" });
    wanjiru = await createAuthUser(db, { name: "Wanjiru", phone: "254711000012" });
    otieno = await createAuthUser(db, { name: "Otieno", phone: "254711000015" });
    amina = await createAuthUser(db, { name: "Amina", phone: "254711000002" });
    brian = await createAuthUser(db, { name: "Brian", phone: "254711000003" });
    chao = await createAuthUser(db, { name: "Chao", phone: "254711000004" });
    await makeOwner(db, owner);
    await db.query(`insert into public.platform_admins (user_id, role) values ($1, 'admin'), ($2, 'reviewer')`, [admin, reviewer]);
    for (const d of [wanjiru, otieno]) {
      await approve(db, owner, d, "identity");
      await approve(db, owner, d, "drive_commercial_passengers");
    }
    wCar = await vehicle(db, wanjiru, "kdc 100a");
    oCar = await vehicle(db, otieno, "kdc 200b");
    await online(db, wanjiru, wCar);
    await online(db, otieno, oCar);
  });

  test("three quick cancellations after a link-up give the first automatic warning", async () => {
    await linkUpAndCancel(amina, amina);
    await linkUpAndCancel(amina, amina);
    assert.deepEqual(await warnings(db, amina), [], "two is below the pattern");
    await linkUpAndCancel(amina, amina);
    assert.deepEqual(await warnings(db, amina), [{ level: 1, rule: "cancel_after_reveal" }]);
    const n = await notices(db, amina, "account_warning");
    assert.equal(n.length, 1);
    assert.deepEqual([n[0].data.level, n[0].data.rule, n[0].data.of], [1, "cancel_after_reveal", 2]);
    const s = await standing(db, amina);
    assert.equal(s.warnings.length, 1);
    assert.equal(s.case_id, null);
    assert.deepEqual(await warnings(db, wanjiru), [], "the driver did nothing wrong");
    assert.equal(await signals(db, wanjiru, "cancel_after_reveal"), 0);
  });

  test("a no-show, a late cancellation and a cancellation by the other side are not counted", async () => {
    const before = await signals(db, brian, "cancel_after_reveal");
    // The driver waits, then ends the ride because Brian did not come out: booked as Brian's for fees only.
    const ride = await requestRide(db, brian);
    await accept(db, wanjiru, ride);
    await asUser(db, wanjiru, () => db.query(`select public.advance_ride($1, 'arrived')`, [ride]));
    await db.query(`update public.rides set arrived_at = now() - interval '6 minutes' where id = $1`, [ride]);
    await cancel(db, wanjiru, ride, "Waited at the gate");
    const c = await one<{ status: string }>(db, `select status from public.connections where subject_id = $1`, [ride]);
    assert.equal(c.status, "cancelled_by_customer");
    assert.equal(await signals(db, brian, "cancel_after_reveal"), before);
    assert.equal(await signals(db, wanjiru, "cancel_after_reveal"), 0);
    await cancel(db, brian, ride);   // the ride went back to searching; Brian stops it

    // Cancelling well after the link-up is ordinary.
    const later = await requestRide(db, brian);
    await accept(db, wanjiru, later);
    await db.query(`update public.connections set established_at = now() - interval '11 minutes' where subject_id = $1`, [later]);
    await cancel(db, brian, later);
    assert.equal(await signals(db, brian, "cancel_after_reveal"), before);

    // The driver cancelling counts against the driver, not the passenger.
    const third = await requestRide(db, brian);
    await accept(db, otieno, third);
    await cancel(db, otieno, third);
    assert.equal(await signals(db, otieno, "cancel_after_reveal"), 1);
    assert.equal(await signals(db, brian, "cancel_after_reveal"), before);
    await asUser(db, brian, () => db.query(`select public.cancel_ride($1, null)`, [third]));
  });

  test("sharing numbers in chat three times gives warning 2; the next pattern opens a case, not a third warning", async () => {
    const req = await ask(db, amina);
    const q = await quote(db, wanjiru, req, 400);
    for (const text of ["My number is 0712 345 678", "Call 0722000111", "ok whatsapp +254 733 444 555"]) await say(db, amina, q, text);
    assert.deepEqual((await warnings(db, amina)).map((w) => w.level), [1, 2]);
    assert.equal((await standing(db, amina)).warnings.length, 2);

    for (const text of ["0712345678", "0712 345 678 please", "0712-345-678"]) await say(db, amina, q, text);
    assert.equal((await notices(db, amina, "account_warning")).length, 2, "only two automatic warnings");
    const s = await standing(db, amina);
    assert.equal(s.case_status, "open");
    assert.equal(s.can_appeal, false, "nothing to appeal until an administrator decides");
    await asUser(db, amina, () => db.query(`select public.cancel_quote_request($1)`, [req]));

    // Nothing is restricted automatically.
    const ride = await requestRide(db, amina);
    await cancel(db, amina, ride);
  });

  test("only an administrator, signed in with two-factor, restricts an account, and it is audited", async () => {
    const cases = await asUser(db, admin, () => rows<Case>(db, `select * from public.admin_abuse_cases('waiting')`));
    assert.equal(cases.length, 1);
    const c = cases[0];
    assert.deepEqual([c.user_id, c.rule, c.status, c.warnings], [amina, "number_share", "open", 3]);
    assert.ok(c.signals.some((s) => s.rule === "cancel_after_reveal" && s.with === "Wanjiru"), "the admin sees what was counted");

    await assert.rejects(asUser(db, amina, () => db.query(`select * from public.admin_abuse_cases('waiting')`)), /Administrators only/);
    await assert.rejects(asUser(db, reviewer, () => db.query(`select public.decide_abuse_case($1, true, 7, 'Sharing numbers')`, [c.case_id])),
      /Only the platform owner and administrators/);
    await assert.rejects(asUser(db, admin, () => db.query(`select public.decide_abuse_case($1, true, 7, 'Sharing numbers')`, [c.case_id]), "aal1"),
      /Only the platform owner and administrators/);
    await assert.rejects(asUser(db, admin, () => db.query(`select public.decide_abuse_case($1, true, 7, 'no')`, [c.case_id])), /short note/);
    await assert.rejects(asUser(db, admin, () => db.query(`select public.decide_abuse_case($1, true, 0, 'Sharing numbers')`, [c.case_id])), /1 to 365/);

    await asUser(db, owner, () => db.query(`select public.decide_abuse_case($1, true, 7, 'Repeated sharing of phone numbers in chat')`, [c.case_id]));
    await assert.rejects(asUser(db, admin, () => db.query(`select public.decide_abuse_case($1, false, null, 'Second look')`, [c.case_id])),
      /already been decided/);
    const audit = await one<{ details: { days: number; user_id: string } }>(db,
      `select details from public.audit_log where action = 'abuse.restricted' and entity_id = $1`, [c.case_id]);
    assert.deepEqual([audit.details.days, audit.details.user_id], [7, amina]);
    const told = await notices(db, amina, "account_restricted");
    assert.deepEqual([told[0].data.days, told[0].data.note], [7, "Repeated sharing of phone numbers in chat"]);

    const s = await standing(db, amina);
    assert.equal(s.case_status, "restricted");
    assert.equal(s.can_appeal, true);
    assert.equal(s.decision_note, "Repeated sharing of phone numbers in chat");
  });

  test("a restricted account can't start anything new, but others are unaffected", async () => {
    const e = await errorOf(requestRide(db, amina));
    assert.match(e.message, /restricted/);
    assert.equal(e.hint, "restricted");
    assert.equal((await errorOf(ask(db, amina))).hint, "restricted");
    const ride = await requestRide(db, brian);
    await cancel(db, brian, ride);
  });

  test("a restricted driver can't go online or quote", async () => {
    // Open a case for Otieno directly (two earlier warnings already recorded), then restrict.
    await db.query(`insert into public.account_warnings (user_id, level, rule) values ($1, 1, 'number_share'), ($1, 2, 'number_share')`, [otieno]);
    await db.query(`insert into public.abuse_cases (user_id, rule) values ($1, 'number_share')`, [otieno]);
    const id = (await one<{ id: string }>(db, `select id from public.abuse_cases where user_id = $1`, [otieno])).id;
    const req = await ask(db, chao);
    await asUser(db, admin, () => db.query(`select public.decide_abuse_case($1, true, 3, 'Asked passengers to pay outside the app')`, [id]));
    assert.equal((await errorOf(quote(db, otieno, req, 300))).hint, "restricted");
    await asUser(db, otieno, () => db.query(`select public.go_offline()`)).catch(() => undefined);
    await db.query(`update public.driver_status set online = false where driver_id = $1`, [otieno]);
    assert.equal((await errorOf(online(db, otieno, oCar))).hint, "restricted");
    await asUser(db, chao, () => db.query(`select public.cancel_quote_request($1)`, [req]));
  });

  test("the person appeals once, and someone other than the decider answers", async () => {
    const { case_id } = await standing(db, amina);
    await assert.rejects(asUser(db, brian, () => db.query(`select public.appeal_abuse_case($1, 'This was not me at all')`, [case_id])), /Case not found/);
    await assert.rejects(asUser(db, amina, () => db.query(`select public.appeal_abuse_case($1, 'sorry')`, [case_id])), /10 to 1,000/);
    await asUser(db, amina, () => db.query(`select public.appeal_abuse_case($1, $2)`,
      [case_id, "  I was giving my landlord's number for the gate code, not mine.  "]));
    await assert.rejects(asUser(db, amina, () => db.query(`select public.appeal_abuse_case($1, 'Please look again at this')`, [case_id])), /already appealed/);
    const s = await standing(db, amina);
    assert.deepEqual([s.appeal_status, s.can_appeal], ["pending", false]);
    const waiting = await asUser(db, admin, () => rows<Case & { appeal_text: string }>(db, `select * from public.admin_abuse_cases('waiting')`));
    assert.equal(waiting.find((c) => c.case_id === case_id)?.appeal_text, "I was giving my landlord's number for the gate code, not mine.");

    await assert.rejects(asUser(db, owner, () => db.query(`select public.decide_appeal($1, true, 'Explained')`, [case_id])), /Someone other/);
    await asUser(db, admin, () => db.query(`select public.decide_appeal($1, true, 'Thanks for explaining. Lifted.')`, [case_id]));
    const after = await standing(db, amina);
    assert.deepEqual([after.case_status, after.appeal_status, after.appeal_note], ["lifted", "overturned", "Thanks for explaining. Lifted."]);
    assert.equal((await notices(db, amina, "appeal_decided"))[0].data.overturned, true);
    assert.ok(await one(db, `select 1 from public.audit_log where action = 'abuse.appeal_decided' and entity_id = $1`, [case_id]));

    const ride = await requestRide(db, amina);
    await cancel(db, amina, ride);
    await assert.rejects(asUser(db, admin, () => db.query(`select public.decide_appeal($1, false, 'Again')`, [case_id])), /No appeal waiting/);
  });

  test("five back-and-forth negotiations with the same person that end without agreement warn both sides", async () => {
    const haggle = async () => {
      const req = await ask(db, chao);
      const q = await quote(db, wanjiru, req, 500);
      await counter(db, chao, q, 350);
      await asUser(db, chao, () => db.query(`select public.decline_quote($1)`, [q]));
      await asUser(db, chao, () => db.query(`select public.cancel_quote_request($1)`, [req]));
    };
    for (let i = 0; i < 4; i++) await haggle();
    assert.equal(await signals(db, chao, "abandoned_negotiation"), 4);
    assert.deepEqual(await warnings(db, chao), []);
    const wBefore = (await warnings(db, wanjiru)).length;
    await haggle();
    assert.deepEqual(await warnings(db, chao), [{ level: 1, rule: "abandoned_negotiation" }]);
    assert.equal((await warnings(db, wanjiru)).length, wBefore + 1, "counted for both people");

    // A quote with no counter-offer, or one that lost because Chao chose another driver, is normal comparing.
    await online(db, otieno, oCar).catch(() => undefined);
    const req = await ask(db, chao);
    const plain = await quote(db, wanjiru, req, 500);
    await asUser(db, chao, () => db.query(`select public.decline_quote($1)`, [plain]));
    assert.equal(await signals(db, chao, "abandoned_negotiation"), 5);
  });

  test("a quote that loses to another driver's is not an abandoned negotiation", async () => {
    await db.query(`update public.abuse_cases set status = 'lifted', restricted_until = now() where user_id = $1`, [otieno]);
    await online(db, otieno, oCar);
    const req = await ask(db, brian);
    const a = await quote(db, wanjiru, req, 500);
    const b = await quote(db, otieno, req, 480);
    await counter(db, brian, a, 400);
    await asUser(db, brian, () => db.query(`select public.accept_offer($1, false)`, [b]));
    assert.equal((await one<{ status: string }>(db, `select status from public.quotes where id = $1`, [a])).status, "lost");
    assert.equal(await signals(db, brian, "abandoned_negotiation"), 0);
  });

  test("people see only their own warnings and cases; signals are for administrators", async () => {
    assert.equal((await asUser(db, brian, () => rows(db, `select * from public.account_warnings where user_id = $1`, [amina]))).length, 0);
    assert.equal((await asUser(db, amina, () => rows(db, `select * from public.account_warnings`))).length, 3);
    assert.equal((await asUser(db, amina, () => rows(db, `select * from public.abuse_signals`))).length, 0);
    assert.ok((await asUser(db, admin, () => rows(db, `select * from public.abuse_signals`))).length > 0);
    await assert.rejects(asUser(db, amina, () => db.query(`select public.record_abuse_signal($1, 'number_share', null, 'quote', gen_random_uuid())`, [brian])),
      /permission denied/);
    await assert.rejects(asUser(db, amina, () => db.query(`insert into public.abuse_cases (user_id, rule) values ($1, 'number_share')`, [brian])),
      /permission denied|row-level security/);
  });

  test("administrators see fee revenue by day and can search transactions; others can't", async () => {
    await asUser(db, owner, () => db.query(`select public.set_fee_settings(true, null, null)`));
    for (const [u, receipt] of [[chao, "SJA1B2C3D4"], [wanjiru, "SJZ9Y8X7W6"]] as const) {
      const id = (await one<{ id: string }>(db,
        `insert into public.payment_intents (user_id, provider, environment, purpose, amount, currency, payer_phone, reference, description)
         values ($1, 'mpesa-daraja', 'sandbox', 'wallet_topup', 100, 'KES', '254711000004', 'SOJONA', 'Sojona wallet top-up') returning id`, [u])).id;
      await db.query(`update public.payment_intents set status = 'succeeded', provider_receipt = $2, confirmed_at = now() where id = $1`, [id, receipt]);
    }
    await asUser(db, brian, () => db.query(`select public.cancel_ride(id, null) from public.rides where passenger_id = $1 and status = 'accepted'`, [brian]));
    await online(db, wanjiru, wCar).catch(() => undefined);
    const ride = await requestRide(db, chao);
    await accept(db, wanjiru, ride);

    const days = await asUser(db, admin, () => rows<{ day: string; connections: string; net_minor: string }>(db, `select * from public.fee_revenue_daily(7)`));
    assert.equal(days.length, 7);
    const today = days[days.length - 1];
    assert.ok(Number(today.connections) >= 1);
    assert.equal(Number(today.net_minor), 2000, "KSh 10 from each side of the one paid link-up");

    const byReceipt = await asUser(db, admin, () => rows<{ source: string; user_name: string; amount_minor: string }>(db,
      `select * from public.admin_search_transactions('sja1b2c3d4')`));
    assert.ok(byReceipt.some((r) => r.source === "mpesa" && r.user_name === "Chao" && Number(r.amount_minor) === 10000));
    const byPhone = await asUser(db, admin, () => rows<{ source: string; kind: string }>(db, `select * from public.admin_search_transactions('0711 000 004')`));
    assert.ok(byPhone.some((r) => r.source === "wallet" && r.kind === "connection_fee"));
    assert.ok(byPhone.some((r) => r.source === "wallet" && r.kind === "topup"));
    assert.ok(await one(db, `select 1 from public.audit_log where action = 'wallet.searched'`));

    await assert.rejects(asUser(db, admin, () => db.query(`select * from public.admin_search_transactions('ab')`)), /at least 3/);
    await assert.rejects(asUser(db, chao, () => db.query(`select * from public.fee_revenue_daily(7)`)), /Administrators only/);
    await assert.rejects(asUser(db, chao, () => db.query(`select * from public.admin_search_transactions('Chao')`)), /Administrators only/);
  });
});
