import { describe, test, before } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createAuthUser, freshDb, makeOwner } from "./helpers/db.ts";
import { one, rows } from "./helpers/rides.ts";

describe("Send Money top-ups to the owner's number", () => {
  let db: PGlite;
  let owner: string, amina: string, brian: string;
  const claim = (user: string, amount: number, code: string, phone = "0711000002") =>
    asUser(db, user, async () => (await one<{ id: string }>(db, `select public.claim_send_money_topup($1, $2, $3) id`, [amount, code, phone])).id);
  const decide = (user: string, id: string, approve: boolean, note: string | null = null, aal: "aal1" | "aal2" = "aal2") =>
    asUser(db, user, () => db.query(`select public.decide_send_money_topup($1, $2, $3)`, [id, approve, note]), aal);
  const balance = async (user: string) => Number((await one<{ b: string }>(db, `select public.wallet_balance($1) b`, [user])).b);

  before(async () => {
    db = await freshDb();
    owner = await createAuthUser(db, { name: "James", email: "owner@example.com" });
    amina = await createAuthUser(db, { name: "Amina", phone: "254711000002" });
    brian = await createAuthUser(db, { name: "Brian", phone: "254711000003" });
    await makeOwner(db, owner);
  });

  test("it is off until the owner sets the number and name; only the owner can, with two-step sign-in", async () => {
    await assert.rejects(claim(amina, 100, "SLK4H7XYZ2"), /not open/);
    await assert.rejects(asUser(db, amina, () => db.query(`select public.set_send_money_topups(true, '0725000000', 'James N')`)), /Only the platform owner/);
    await assert.rejects(asUser(db, owner, () => db.query(`select public.set_send_money_topups(true, '0725000000', 'James N')`), "aal1"), /Only the platform owner/);
    await assert.rejects(asUser(db, owner, () => db.query(`select public.set_send_money_topups(true, null, null)`)), /Set the number/);
    await asUser(db, owner, () => db.query(`select public.set_send_money_topups(true, '0725 000 000', 'James N')`));
    const d = await asUser(db, amina, () => one<{ enabled: boolean; number: string; name: string }>(db, `select * from public.send_money_details()`));
    assert.deepEqual([d.enabled, d.number, d.name], [true, "254725000000", "James N"]);
    const audit = await rows<{ action: string }>(db, `select action from public.audit_log where action = 'fees.send_money_changed'`);
    assert.equal(audit.length, 1);
  });

  test("a claim needs a real-looking code, a number and an amount within the limits, and each code counts once", async () => {
    await assert.rejects(claim(amina, 100, "123"), /10-character M-Pesa code/);
    await assert.rejects(claim(amina, 100, "SLK4H7XYZ2", "12345"), /M-Pesa number you sent from/);
    await assert.rejects(claim(amina, 5, "SLK4H7XYZ2"), /between KSh 10 and KSh 250000/);
    await assert.rejects(claim(amina, 250001, "SLK4H7XYZ2"), /between KSh 10 and KSh 250000/);
    await claim(amina, 200, " slk4h7xyz2 ");
    await assert.rejects(claim(brian, 200, "SLK4H7XYZ2"), /already been used/);
    assert.equal(await balance(amina), 0, "nothing is credited before an administrator checks it");
  });

  test("approving credits the wallet once and tells the person; only administrators decide", async () => {
    const id = await claim(amina, 300, "SLK4H7XYZ3");
    await assert.rejects(decide(amina, id, true), /Not allowed/);
    await assert.rejects(decide(owner, id, true, null, "aal1"), /Not allowed/);
    const queue = await asUser(db, owner, () => rows<{ code: string; amount_minor: string; name: string }>(db, `select * from public.pending_send_money_topups()`));
    assert.deepEqual(queue.map((q) => q.code), ["SLK4H7XYZ2", "SLK4H7XYZ3"]);
    assert.equal(queue[1].name, "Amina");
    await decide(owner, id, true);
    assert.equal(await balance(amina), 30000);
    await assert.rejects(decide(owner, id, true), /already succeeded/);
    await assert.rejects(decide(owner, id, false, "changed my mind"), /already succeeded/);
    assert.equal(await balance(amina), 30000, "never credited twice");
    const notices = await rows<{ kind: string }>(db, `select kind from public.notifications where user_id = $1`, [amina]);
    assert.ok(notices.some((n) => n.kind === "wallet_credited"));
  });

  test("rejecting needs a reason, credits nothing and tells the person why", async () => {
    const [first] = await asUser(db, owner, () => rows<{ id: string }>(db, `select id from public.pending_send_money_topups()`));
    await assert.rejects(decide(owner, first.id, false), /Say why/);
    await decide(owner, first.id, false, "No payment with this code on the Sojona phone");
    assert.equal(await balance(amina), 30000);
    const mine = await asUser(db, amina, () => rows<{ code: string; status: string; detail: string }>(db, `select * from public.my_send_money_topups()`));
    assert.deepEqual(mine.map((m) => [m.code, m.status]), [["SLK4H7XYZ3", "succeeded"], ["SLK4H7XYZ2", "failed"]]);
    const n = await one<{ data: { reason: string } }>(db, `select data from public.notifications where user_id = $1 and kind = 'topup_rejected'`, [amina]);
    assert.match(n.data.reason, /No payment/);
  });

  test("at most 3 claims wait at once, and switching off stops new claims", async () => {
    await claim(brian, 50, "AAAAAAAAA1", "0711000003");
    await claim(brian, 50, "AAAAAAAAA2", "0711000003");
    await claim(brian, 50, "AAAAAAAAA3", "0711000003");
    await assert.rejects(claim(brian, 50, "AAAAAAAAA4", "0711000003"), /3 top-ups waiting/);
    await asUser(db, owner, () => db.query(`select public.set_send_money_topups(false, '0725000000', 'James N')`));
    await assert.rejects(claim(amina, 50, "BBBBBBBBB1"), /not open/);
    const d = await asUser(db, amina, () => one<{ number: string | null }>(db, `select * from public.send_money_details()`));
    assert.equal(d.number, null, "the number isn't shown while it is off");
  });
});
