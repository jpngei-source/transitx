import { describe, test, before } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createAuthUser, freshDb, makeOwner } from "./helpers/db.ts";
import { approve, one, rows } from "./helpers/rides.ts";

const WESTLANDS = { lat: -1.2676, lng: 36.8108 };

const balance = async (db: PGlite, user: string) =>
  Number((await one<{ b: string }>(db, `select public.wallet_balance($1) b`, [user])).b);

/** Records an M-Pesa top-up the way the callback does: insert pending, then set the final status. */
async function topUp(db: PGlite, user: string, shillings: number, status = "succeeded") {
  const id = (await one<{ id: string }>(db,
    `insert into public.payment_intents (user_id, provider, environment, purpose, amount, currency, payer_phone, reference, description)
     values ($1, 'mpesa-daraja', 'production', 'wallet_topup', $2, 'KES', '254711000000', 'SOJONA', 'Sojona wallet top-up') returning id`,
    [user, shillings])).id;
  await db.query(`update public.payment_intents set status = $2, provider_receipt = $3, confirmed_at = now() where id = $1`,
    [id, status, `R${Math.random().toString(36).slice(2, 11).toUpperCase()}`]);
  return id;
}

type Redeem = { ok: boolean; message: string | null; amount_minor: string; balance_minor: string };
const redeem = (db: PGlite, user: string, code: string) =>
  asUser(db, user, () => one<Redeem>(db, `select * from public.redeem_promo_code($1)`, [code]));

describe("pilot: first top-up bonus, promo codes and quick start for drivers", () => {
  let db: PGlite;
  let owner: string, admin: string, amina: string, brian: string, rider: string;

  before(async () => {
    db = await freshDb({ pilot: true });
    owner = await createAuthUser(db, { name: "Owner", email: "owner@example.com" });
    admin = await createAuthUser(db, { name: "Admin", email: "admin@example.com" });
    amina = await createAuthUser(db, { name: "Amina", phone: "254711000002" });
    brian = await createAuthUser(db, { name: "Brian", phone: "254711000003" });
    rider = await createAuthUser(db, { name: "Kamau", phone: "254711000010" });
    await makeOwner(db, owner);
    await db.query(`insert into public.platform_admins (user_id, role) values ($1, 'admin')`, [admin]);
  });

  test("the first two top-ups are each doubled in full; the third gets nothing", async () => {
    const mine = await asUser(db, amina, () => one<{ amount_minor: string; unlocked: boolean; unlock_topup_minor: string; topups_left: number; topups_total: number }>(db,
      `select * from public.my_signup_bonus()`));
    assert.deepEqual([Number(mine.amount_minor), mine.unlocked, Number(mine.unlock_topup_minor), mine.topups_left, mine.topups_total],
      [25000000, false, 1000, 2, 2]);
    assert.equal(await balance(db, amina), 0, "nothing to spend before a top-up");

    await topUp(db, amina, 10, "failed");
    assert.equal(await balance(db, amina), 0, "a failed top-up doubles nothing");

    await topUp(db, amina, 10);
    assert.equal(await balance(db, amina), 2000, "KSh 10 top-up plus KSh 10 extra");
    const left = await asUser(db, amina, () => one<{ topups_left: number; unlocked: boolean }>(db, `select * from public.my_signup_bonus()`));
    assert.deepEqual([left.topups_left, left.unlocked], [1, false]);

    await topUp(db, amina, 5000);
    assert.equal(await balance(db, amina), 2000 + 1000000, "KSh 5,000 plus KSh 5,000 extra: no KSh 100 limit any more");
    const entries = await rows<{ kind: string; amount_minor: string; description: string }>(db,
      `select kind, amount_minor, description from public.wallet_entries where user_id = $1 and kind = 'bonus' order by created_at`, [amina]);
    assert.deepEqual(entries.map((e) => [Number(e.amount_minor), e.description]),
      [[1000, "Top-up bonus (1 of 2)"], [500000, "Top-up bonus (2 of 2)"]]);

    await topUp(db, amina, 50);
    assert.equal(await balance(db, amina), 1002000 + 5000, "the third top-up isn't doubled");
    const done = await asUser(db, amina, () => one<{ topups_left: number; unlocked: boolean }>(db, `select * from public.my_signup_bonus()`));
    assert.deepEqual([done.topups_left, done.unlocked], [0, true]);
  });

  test("the biggest top-up (KSh 250,000) is doubled too, and a top-up is never matched twice", async () => {
    const id = await topUp(db, brian, 250000);
    assert.equal(await balance(db, brian), 50000000, "KSh 250,000 plus KSh 250,000 extra");
    await db.query(`select public.unlock_signup_bonus($1, $2)`, [brian, id]);
    assert.equal(await balance(db, brian), 50000000, "calling it again for the same top-up adds nothing");
    await topUp(db, rider, 50);
    assert.equal(await balance(db, rider), 10000, "a provider's KSh 50 plus KSh 50 extra");
  });

  test("a top-up below the qualifying amount isn't doubled and doesn't use up a turn", async () => {
    const small = await createAuthUser(db, { name: "Small Topper" });
    await asUser(db, owner, () => db.query(`select public.set_launch_settings(null, null, 5000)`));
    await topUp(db, small, 20);
    assert.equal(await balance(db, small), 2000);
    await topUp(db, small, 60);
    await topUp(db, small, 70);
    assert.equal(await balance(db, small), 2000 + 12000 + 14000, "both qualifying top-ups doubled");
    await asUser(db, owner, () => db.query(`select public.set_launch_settings(null, null, 1000)`));
  });

  test("only the owner changes pilot settings, and it is audited", async () => {
    await assert.rejects(asUser(db, admin, () => db.query(`select public.set_launch_settings(false, null, null)`)), /Only the platform owner/);
    await assert.rejects(asUser(db, owner, () => db.query(`select public.set_launch_settings(null, 2050, null)`)), /whole shillings/);
    await assert.rejects(asUser(db, owner, () => db.query(`select public.set_launch_settings(null, 25000100, null)`)), /KSh 250,000/);
    await assert.rejects(asUser(db, owner, () => db.query(`select public.set_launch_settings(null, null, null, 0)`)), /from 1 to 10/);
    await asUser(db, owner, () => db.query(`select public.set_launch_settings(null, 3000, null, 1)`));
    const late = await createAuthUser(db, { name: "Late" });
    const lateRow = await one<{ a: string; n: number }>(db, `select amount_minor a, topups_to_match n from public.signup_bonuses where user_id = $1`, [late]);
    assert.deepEqual([Number(lateRow.a), lateRow.n], [3000, 1], "a person's offer is fixed when they join");
    await topUp(db, late, 100);
    assert.equal(await balance(db, late), 10000 + 3000, "limited to KSh 30 under that setting");
    assert.equal((await one<{ d: string }>(db, `select description d from public.wallet_entries where user_id = $1 and kind = 'bonus'`, [late])).d,
      "First top-up bonus");
    await asUser(db, owner, () => db.query(`select public.set_launch_settings(null, 0, null)`));
    const none = await createAuthUser(db, { name: "None" });
    assert.equal((await rows(db, `select 1 from public.signup_bonuses where user_id = $1`, [none])).length, 0, "KSh 0 means no bonus");
    await asUser(db, owner, () => db.query(`select public.set_launch_settings(null, 25000000, null, 2)`));
    const audit = await rows(db, `select 1 from public.audit_log where action = 'pilot.settings_changed'`);
    assert.equal(audit.length, 5);
  });

  test("promo codes: the owner creates them; a person redeems once and the money is in the wallet at once", async () => {
    await assert.rejects(asUser(db, admin, () => db.query(`select public.create_promo_code('BODA50', 5000)`)), /Only the platform owner/);
    await assert.rejects(asUser(db, owner, () => db.query(`select public.create_promo_code('BODA50', 5050)`)), /whole shillings/);
    const code = (await asUser(db, owner, () => one<{ c: string }>(db, `select public.create_promo_code('boda-50', 5000, 2, null, 'Eldama Ravine stage') c`))).c;
    assert.equal(code, "BODA50");
    await assert.rejects(asUser(db, owner, () => db.query(`select public.create_promo_code('BODA50', 1000)`)), /already exists/);

    const before = await balance(db, rider);
    const r = await redeem(db, rider, " boda 50 ");
    assert.deepEqual([r.ok, Number(r.amount_minor), Number(r.balance_minor)], [true, 5000, before + 5000]);
    assert.equal(await balance(db, rider), before + 5000);
    const entry = await one<{ kind: string; description: string }>(db,
      `select kind, description from public.wallet_entries where user_id = $1 and kind = 'promo'`, [rider]);
    assert.deepEqual(entry, { kind: "promo", description: "Promo code BODA50" });

    const again = await redeem(db, rider, "BODA50");
    assert.equal(again.ok, false);
    assert.match(again.message!, /already used/);
    assert.equal(await balance(db, rider), before + 5000);

    assert.equal((await redeem(db, amina, "BODA50")).ok, true);
    const full = await redeem(db, brian, "BODA50");
    assert.equal(full.ok, false);
    assert.match(full.message!, /used up/);

    const list = await asUser(db, admin, () => rows<{ code: string; redemptions: number; credited_minor: string }>(db,
      `select code, redemptions, credited_minor from public.promo_code_list()`));
    assert.deepEqual(list.map((l) => [l.code, l.redemptions, Number(l.credited_minor)]), [["BODA50", 2, 10000]]);
    await assert.rejects(asUser(db, rider, () => db.query(`select * from public.promo_code_list()`)), /Administrators only/);
  });

  test("random codes, switched-off and expired codes", async () => {
    const code = (await asUser(db, owner, () => one<{ c: string }>(db, `select public.create_promo_code(null, 1000) c`))).c;
    assert.match(code, /^[A-HJ-NP-Z2-9]{8}$/);
    const id = (await one<{ id: string }>(db, `select id from public.promo_codes where code = $1`, [code])).id;
    await asUser(db, owner, () => db.query(`select public.set_promo_code_active($1, false)`, [id]));
    assert.match((await redeem(db, brian, code)).message!, /isn't valid/);
    await asUser(db, owner, () => db.query(`select public.set_promo_code_active($1, true)`, [id]));
    await db.query(`update public.promo_codes set expires_at = now() - interval '1 minute' where id = $1`, [id]);
    assert.match((await redeem(db, brian, code)).message!, /expired/);
    const actions = await rows<{ action: string }>(db, `select action from public.audit_log where action like 'promo.%' order by id`);
    assert.deepEqual(actions.map((a) => a.action), ["promo.created", "promo.created", "promo.deactivated", "promo.activated"]);
  });

  test("deleting codes: unused ones vanish, used ones stop working but keep their history", async () => {
    const unused = (await asUser(db, owner, () => one<{ c: string }>(db, `select public.create_promo_code('GONE20', 2000) c`))).c;
    const unusedId = (await one<{ id: string }>(db, `select id from public.promo_codes where code = $1`, [unused])).id;
    await assert.rejects(asUser(db, admin, () => db.query(`select public.delete_promo_code($1)`, [unusedId])), /Only the platform owner/);
    await asUser(db, owner, () => db.query(`select public.delete_promo_code($1)`, [unusedId]));
    assert.equal((await rows(db, `select 1 from public.promo_codes where id = $1`, [unusedId])).length, 0);

    const usedId = (await one<{ id: string }>(db, `select id from public.promo_codes where code = 'BODA50'`)).id;
    const credited = await rows(db, `select 1 from public.promo_redemptions where promo_code_id = $1`, [usedId]);
    assert.ok(credited.length > 0);
    await asUser(db, owner, () => db.query(`select public.delete_promo_code($1)`, [usedId]));
    const kept = await one<{ active: boolean; deleted: boolean }>(db,
      `select active, deleted_at is not null deleted from public.promo_codes where id = $1`, [usedId]);
    assert.deepEqual(kept, { active: false, deleted: true });
    assert.equal((await rows(db, `select 1 from public.promo_redemptions where promo_code_id = $1`, [usedId])).length, credited.length);
    const fresh = await createAuthUser(db, { name: "Late Comer" });
    assert.match((await redeem(db, fresh, "BODA50")).message!, /isn't valid/);
    const listed = await asUser(db, owner, () => rows<{ code: string }>(db, `select code from public.promo_code_list()`));
    assert.ok(!listed.some((l) => l.code === "BODA50" || l.code === "GONE20"));
    await assert.rejects(asUser(db, owner, () => db.query(`select public.set_promo_code_active($1, true)`, [usedId])), /not found/);
    await assert.rejects(asUser(db, owner, () => db.query(`select public.delete_promo_code($1)`, [usedId])), /not found/);
    const deletes = await rows(db, `select 1 from public.audit_log where action = 'promo.deleted'`);
    assert.equal(deletes.length, 2);
  });

  test("too many wrong codes are refused for an hour", async () => {
    const guesser = await createAuthUser(db, { name: "Guesser" });
    for (let i = 0; i < 10; i++) assert.equal((await redeem(db, guesser, `WRONG${i}`)).ok, false);
    await asUser(db, owner, () => db.query(`select public.create_promo_code('REAL10', 1000)`));
    const blocked = await redeem(db, guesser, "REAL10");
    assert.equal(blocked.ok, false);
    assert.match(blocked.message!, /Too many/);
  });

  test("nobody can read codes or write bonuses and redemptions directly", async () => {
    await asUser(db, rider, async () => {
      await assert.rejects(db.query(`select * from public.promo_codes`));
      await assert.rejects(db.query(`insert into public.signup_bonuses (user_id, amount_minor) values ($1, 100000)`, [rider]));
      await assert.rejects(db.query(`select public.unlock_signup_bonus($1, null)`, [rider]));
      const mine = await rows(db, `select * from public.promo_redemptions`);
      assert.equal(mine.length, 1, "only their own redemption");
    });
  });

  test("quick start: a driver goes live with the front and back of their national ID", async () => {
    const driver = await createAuthUser(db, { name: "Mutua", phone: "254711000030" });
    const bike = await asUser(db, driver, async () => (await one<{ id: string }>(db,
      `insert into public.vehicles (owner_id, category, make, model, colour, plate, seats)
       values ($1, 'motorbike', 'Boxer', 'BM150', 'Red', 'kmfa 555c', 1) returning id`, [driver])).id);
    const goOnline = () => asUser(db, driver, () => db.query(`select public.go_online($1, $2, $3, null)`, [bike, WESTLANDS.lat, WESTLANDS.lng]));
    await assert.rejects(goOnline(), /Complete the checks/);

    const s = await asUser(db, driver, async () => (await one<{ id: string }>(db,
      `insert into public.verification_submissions (user_id, country_code, capability) values ($1, 'KE', 'identity') returning id`, [driver])).id);
    const add = (t: string) => asUser(db, driver, () => db.query(
      `insert into public.verification_documents (submission_id, document_type, storage_path) values ($1, $2, $3)`, [s, t, `${driver}/${s}/${t}.jpg`]));
    await add("national_id_front");
    await assert.rejects(asUser(db, driver, () => db.query(`update public.verification_submissions set status = 'pending' where id = $1`, [s])),
      /every required document/, "both sides are needed");
    await add("national_id_back");
    await asUser(db, driver, () => db.query(`update public.verification_submissions set status = 'pending' where id = $1`, [s]));

    await goOnline();
    const status = await asUser(db, driver, () => one<{ pilot_quick_start: boolean; id_submitted: boolean; id_approved: boolean; fully_compliant: boolean }>(db,
      `select * from public.my_pilot_status()`));
    assert.deepEqual(status, { pilot_quick_start: true, id_submitted: true, id_approved: false, fully_compliant: false });
    assert.equal((await one<{ b: string }>(db, `select public.trust_badge($1) b`, [driver])).b, "id_submitted");
    assert.equal((await one<{ ok: boolean }>(db, `select public.can_share_journeys($1) ok`, [driver])).ok, true);

    // Rejecting the ID ends quick start.
    await asUser(db, owner, () => db.query(`select public.review_submission($1, false, 'Photo is blurred')`, [s]));
    assert.equal((await one<{ ok: boolean }>(db, `select public.can_drive_on_demand($1) ok`, [driver])).ok, false);
    await assert.rejects(goOnline(), /Complete the checks/);
  });

  test("Fully compliant once the ID and the work documents are approved; quick start can be switched off", async () => {
    const driver = await createAuthUser(db, { name: "Wafula", phone: "254711000031" });
    await approve(db, owner, driver, "identity");
    assert.equal((await one<{ b: string }>(db, `select public.trust_badge($1) b`, [driver])).b, "identity_verified");
    assert.equal((await one<{ ok: boolean }>(db, `select public.can_drive_on_demand($1) ok`, [driver])).ok, true, "pilot: approved ID is enough");

    await asUser(db, owner, () => db.query(`select public.set_launch_settings(false, null, null)`));
    assert.equal((await one<{ ok: boolean }>(db, `select public.can_drive_on_demand($1) ok`, [driver])).ok, false, "full rules without the pilot");

    await approve(db, owner, driver, "drive_commercial_passengers");
    assert.equal((await one<{ ok: boolean }>(db, `select public.can_drive_on_demand($1) ok`, [driver])).ok, true);
    assert.equal((await one<{ b: string }>(db, `select public.trust_badge($1) b`, [driver])).b, "provider_verified");
    const status = await asUser(db, driver, () => one<{ fully_compliant: boolean }>(db, `select fully_compliant from public.my_pilot_status()`));
    assert.equal(status.fully_compliant, true);
    await asUser(db, owner, () => db.query(`select public.set_launch_settings(true, null, null)`));
  });
});
