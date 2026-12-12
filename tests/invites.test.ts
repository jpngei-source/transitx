import { describe, test, before } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createAuthUser, freshDb, makeOwner } from "./helpers/db.ts";
import { one, rows } from "./helpers/rides.ts";

const balance = async (db: PGlite, user: string) =>
  Number((await one<{ b: string }>(db, `select public.wallet_balance($1) b`, [user])).b);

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
const enter = (db: PGlite, user: string, code: string) =>
  asUser(db, user, () => one<Redeem>(db, `select * from public.redeem_promo_code($1)`, [code]));
const codeOf = async (db: PGlite, user: string) =>
  (await one<{ c: string }>(db, `select invite_code c from public.profiles where id = $1`, [user])).c;
type Mine = { invite_code: string; download_url: string; reward_max_minor: string; joined: number; rewarded: number;
  earned_minor: string; invited_by: string | null; can_use_code: boolean };
const mine = (db: PGlite, user: string) => asUser(db, user, () => one<Mine>(db, `select * from public.my_invites()`));

describe("invite friends: personal codes and a reward up to KSh 20 on the friend's first top-up", () => {
  let db: PGlite;
  let owner: string, james: string, amina: string, brian: string, wanjiru: string;

  before(async () => {
    // Bonuses off, so balances show only the invite reward.
    db = await freshDb();
    owner = await createAuthUser(db, { name: "Owner", email: "owner@example.com" });
    james = await createAuthUser(db, { name: "James Ngei", phone: "254711000001" });
    amina = await createAuthUser(db, { name: "Amina", phone: "254711000002" });
    brian = await createAuthUser(db, { name: "Brian", phone: "254711000003" });
    wanjiru = await createAuthUser(db, { name: "Wanjiru Kamau", phone: "254711000004" });
    await makeOwner(db, owner);
  });

  test("everyone gets a readable personal code that never changes", async () => {
    const code = await codeOf(db, james);
    assert.match(code, /^JAMES[A-HJ-NP-Z2-9]{3}$/);
    await asUser(db, james, () => db.query(`update public.profiles set invite_code = 'HACKED1' where id = $1`, [james]));
    assert.equal(await codeOf(db, james), code, "a person can't change their code");
    const m = await mine(db, james);
    assert.equal(m.invite_code, code);
    assert.match(m.download_url, /^https:\/\//);
    assert.deepEqual([Number(m.reward_max_minor), m.joined, m.rewarded, Number(m.earned_minor), m.can_use_code], [2000, 0, 0, 0, true]);
  });

  test("a friend enters the code in the wallet's code box; the inviter is paid on the friend's first top-up, up to KSh 20", async () => {
    const r = await enter(db, amina, (await codeOf(db, james)).toLowerCase());
    assert.deepEqual([r.ok, r.message, Number(r.amount_minor)], [true, "James", 0]);
    assert.equal((await mine(db, amina)).invited_by, "James");
    assert.equal((await mine(db, amina)).can_use_code, false);

    await topUp(db, amina, 500, "failed");
    assert.equal(await balance(db, james), 0, "a failed top-up pays nothing");
    await topUp(db, amina, 500);
    assert.equal(await balance(db, james), 2000, "KSh 500 top-up: the inviter gets the KSh 20 limit");
    const e = await one<{ kind: string; description: string }>(db,
      `select kind, description from public.wallet_entries where user_id = $1`, [james]);
    assert.deepEqual([e.kind, e.description], ["referral", "Invite reward: Amina joined"]);
    await topUp(db, amina, 500);
    assert.equal(await balance(db, james), 2000, "only the first top-up counts");

    // A small first top-up pays the same small amount.
    await enter(db, brian, await codeOf(db, james));
    await topUp(db, brian, 10);
    assert.equal(await balance(db, james), 3000, "KSh 10 top-up: KSh 10 to the inviter");
    const m = await mine(db, james);
    assert.deepEqual([m.joined, m.rewarded, Number(m.earned_minor)], [2, 2, 3000]);
  });

  test("codes can't be your own, used twice, or used after your first top-up", async () => {
    const own = await enter(db, wanjiru, await codeOf(db, wanjiru));
    assert.equal(own.ok, false);
    assert.match(own.message!, /your own invite code/);
    assert.equal((await enter(db, wanjiru, await codeOf(db, amina))).ok, true);
    const again = await enter(db, wanjiru, await codeOf(db, brian));
    assert.match(again.message!, /already used an invite code/);
    assert.match((await enter(db, amina, await codeOf(db, wanjiru))).message!, /already used an invite code/);

    const late = await createAuthUser(db, { name: "Late Comer" });
    await topUp(db, late, 50);
    const r = await enter(db, late, await codeOf(db, james));
    assert.equal(r.ok, false);
    assert.match(r.message!, /before your first top-up/);
    assert.equal((await rows(db, `select 1 from public.referrals where invitee_id = $1`, [late])).length, 0);
    assert.match((await enter(db, late, "NOSUCHCODE")).message!, /isn't valid/);
  });

  test("only the owner changes the reward and download link, audited; KSh 0 switches rewards off", async () => {
    await assert.rejects(asUser(db, james, () => db.query(`select public.set_invite_settings(5000, null)`)), /Only the platform owner/);
    await assert.rejects(asUser(db, owner, () => db.query(`select public.set_invite_settings(2050, null)`)), /whole shillings/);
    await assert.rejects(asUser(db, owner, () => db.query(`select public.set_invite_settings(null, 'http://x.example')`)), /https/);
    await asUser(db, owner, () => db.query(`select public.set_invite_settings(0, 'https://example.com/sojona')`));
    assert.equal((await mine(db, james)).download_url, "https://example.com/sojona");
    const before = await balance(db, amina);
    await topUp(db, wanjiru, 100);
    assert.equal(await balance(db, amina), before, "rewards switched off");
    await asUser(db, owner, () => db.query(`select public.set_invite_settings(2000, null)`));
    assert.equal((await mine(db, james)).download_url, "https://example.com/sojona", "null keeps the link");
    assert.equal((await rows(db, `select 1 from public.audit_log where action = 'invites.settings_changed'`)).length, 2);
    const board = await asUser(db, owner, () => rows<{ display_name: string; joined: number }>(db, `select * from public.invite_leaderboard()`));
    assert.deepEqual([board[0].display_name, board[0].joined], ["James Ngei", 2]);
    await assert.rejects(asUser(db, james, () => db.query(`select * from public.invite_leaderboard()`)), /Administrators only/);
  });

  test("nobody writes invites or rewards directly, and promo codes can't copy an invite code", async () => {
    await assert.rejects(asUser(db, brian, () => db.query(`insert into public.referrals (invitee_id, inviter_id) values ($1, $2)`, [brian, james])));
    await assert.rejects(asUser(db, brian, () => db.query(`select public.reward_referral($1, null)`, [brian])));
    const jamesCode = await codeOf(db, james);
    await assert.rejects(asUser(db, owner, () => db.query(`select public.create_promo_code($1, 1000)`, [jamesCode])),
      /already exists/);
  });
});
