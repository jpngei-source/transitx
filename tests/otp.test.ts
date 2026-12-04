import { describe, test, before } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createAuthUser, freshDb, makeOwner } from "./helpers/db.ts";

// Sign-in codes: limits on sending, limits on guessing, the delivery log and admin settings.
describe("sign-in codes", () => {
  let db: PGlite;
  let owner: string, member: string;
  const PHONE = "254712000001";

  type Begin = { ok: boolean; challenge_id: string | null; reason: string | null; retry_after_seconds: number; expires_in_seconds: number };
  const begin = async (dest: string, hash = "h1", channel = "sms", ip: string | null = "10.0.0.1") =>
    (await db.query<Begin>(`select * from public.otp_begin($1, $2, $3, $4)`, [channel, dest, hash, ip])).rows[0];
  const check = async (dest: string, hash: string, channel = "sms") =>
    (await db.query<{ outcome: string; attempts_left: number }>(`select * from public.otp_check($1, $2, $3, '10.0.0.1')`, [channel, dest, hash])).rows[0];
  // Moves a destination's codes back in time, as if they were sent earlier.
  const age = (dest: string, interval: string) =>
    db.query(`update public.otp_challenges set created_at = created_at - $2::interval, expires_at = expires_at - $2::interval,
              finished_at = finished_at - $2::interval where destination = $1`, [dest, interval]);

  before(async () => {
    db = await freshDb();
    owner = await createAuthUser(db, { name: "Owner", email: "owner@example.com" });
    member = await createAuthUser(db, { name: "Member", phone: "254711000002" });
    await makeOwner(db, owner);
  });

  test("at launch only email codes are on; SMS stays off until an administrator switches it on", async () => {
    const seen = await asUser(db, member, () => db.query<{ email: boolean; sms: boolean }>(`select * from public.otp_channels()`));
    assert.deepEqual(seen.rows[0], { email: true, sms: false });
    const anon = await db.query<{ ok: boolean }>(`select has_function_privilege('anon', 'public.otp_channels()', 'execute') ok`);
    assert.equal(anon.rows[0].ok, true, "the sign-in screen can ask before anyone is signed in");
    assert.equal((await begin("254712000099")).reason, "channel_off", "no SMS is sent while it is off");
    await db.query(`update public.otp_settings set sms_enabled = true`); // the rest of these tests use SMS
  });

  test("a code is issued with the configured lifetime, and a second one must wait", async () => {
    const first = await begin(PHONE);
    assert.equal(first.ok, true);
    assert.equal(first.expires_in_seconds, 300);
    assert.equal(first.retry_after_seconds, 60);
    const again = await begin(PHONE);
    assert.equal(again.ok, false);
    assert.equal(again.reason, "too_soon");
    assert.ok(again.retry_after_seconds > 0 && again.retry_after_seconds <= 60);
  });

  test("the right code verifies once; a newer code replaces the older one", async () => {
    assert.deepEqual(await check(PHONE, "h1"), { outcome: "verified", attempts_left: 0 });
    assert.equal((await check(PHONE, "h1")).outcome, "no_code", "a used code cannot be used again");

    const dest = "254712000003";
    await begin(dest, "old");
    await age(dest, "2 minutes");
    await begin(dest, "new");
    assert.equal((await check(dest, "old")).outcome, "wrong_code", "the older code no longer works");
    assert.equal((await check(dest, "new")).outcome, "verified");
  });

  test("wrong guesses are counted, and too many lock the number for a while", async () => {
    const dest = "254712000004";
    await begin(dest, "right");
    for (let left = 4; left >= 1; left--) assert.deepEqual(await check(dest, "wrong"), { outcome: "wrong_code", attempts_left: left });
    assert.equal((await check(dest, "wrong")).outcome, "locked");
    assert.equal((await check(dest, "right")).outcome, "no_code", "the locked code is dead");
    await age(dest, "2 minutes");
    const blocked = await begin(dest, "again");
    assert.equal(blocked.reason, "locked");
    assert.ok(blocked.retry_after_seconds > 25 * 60);
    await age(dest, "31 minutes");
    assert.equal((await begin(dest, "again")).ok, true, "the lock ends");
    const logged = await db.query<{ outcome: string }>(
      `select outcome from public.otp_verification_attempts where destination = $1 order by created_at`, [dest]);
    assert.deepEqual(logged.rows.map((r) => r.outcome), ["wrong_code", "wrong_code", "wrong_code", "wrong_code", "locked", "no_code"]);
  });

  test("an expired code is refused", async () => {
    const dest = "254712000005";
    await begin(dest, "c");
    await age(dest, "6 minutes");
    assert.equal((await check(dest, "c")).outcome, "expired");
  });

  test("hourly, daily and per-device limits stop repeated requests", async () => {
    const dest = "254712000006";
    for (let i = 0; i < 5; i++) {
      assert.equal((await begin(dest, `c${i}`, "sms", null)).ok, true);
      await age(dest, "61 seconds");
    }
    assert.equal((await begin(dest, "c5", "sms", null)).reason, "hourly_limit");
    await age(dest, "1 hour");
    for (let i = 0; i < 5; i++) {
      assert.equal((await begin(dest, `d${i}`, "sms", null)).ok, true);
      await age(dest, "61 seconds");
    }
    await age(dest, "1 hour");
    assert.equal((await begin(dest, "d5", "sms", null)).reason, "daily_limit");

    for (let i = 0; i < 20; i++) await begin(`25471300${String(i).padStart(4, "0")}`, "x", "sms", "10.9.9.9");
    assert.equal((await begin("254713999999", "x", "sms", "10.9.9.9")).reason, "ip_limit");
  });

  test("SMS goes only to Kenyan mobile numbers; email has no such limit", async () => {
    assert.equal((await begin("447700900123")).reason, "not_allowed");
    assert.equal((await begin("254201234567")).reason, "not_allowed", "landlines are not texted");
    assert.equal((await begin("254110000001")).ok, true, "011x numbers are mobiles");
    assert.equal((await begin("someone@example.com", "e", "email")).ok, true);
  });

  test("deliveries are logged and updated by delivery reports", async () => {
    const id = (await begin("254712000007")).challenge_id!;
    await db.query(`select public.otp_record_delivery($1, 'sms', 'ping_africa', 1, 'failed', null, null, 'HTTP 500')`, [id]);
    await db.query(`select public.otp_record_delivery($1, 'sms', 'africastalking', 2, 'accepted', 'ATX1', 'KES 0.80')`, [id]);
    assert.equal((await db.query<{ n: number }>(`select public.otp_delivery_report('africastalking', 'ATX1', 'delivered') n`)).rows[0].n, 1);
    await db.query(`select public.otp_delivery_report('africastalking', 'ATX1', 'sent')`);
    const rows = await db.query<{ provider: string; status: string; try_number: number }>(
      `select provider, status, try_number from public.otp_deliveries where challenge_id = $1 order by try_number`, [id]);
    assert.deepEqual(rows.rows, [
      { provider: "ping_africa", status: "failed", try_number: 1 },
      { provider: "africastalking", status: "delivered", try_number: 2 },
    ], "a late 'sent' does not undo 'delivered'");
  });

  test("the server finds the existing account for a phone or email, so a new provider changes nothing", async () => {
    const found = await db.query<{ id: string }>(`select public.auth_user_for_contact('sms', '254711000002') id`);
    assert.equal(found.rows[0].id, member);
    const byEmail = await db.query<{ id: string }>(`select public.auth_user_for_contact('email', 'OWNER@example.com') id`);
    assert.equal(byEmail.rows[0].id, owner);
    assert.equal((await db.query<{ id: string | null }>(`select public.auth_user_for_contact('sms', '254700999999') id`)).rows[0].id, null);
  });

  test("only the owner and administrators change providers and limits, and each change is audited", async () => {
    const args = `'africastalking', 'ping_africa', 'brevo', true, true, 300, 90, 4, 8, 5, 30`;
    await assert.rejects(asUser(db, member, () => db.query(`select public.set_otp_settings(${args})`)), /Only the platform owner/);
    await assert.rejects(asUser(db, owner, () => db.query(`select public.set_otp_settings(${args})`), "aal1"), /Only the platform owner/);
    await assert.rejects(asUser(db, owner, () => db.query(
      `select public.set_otp_settings('ping_africa', null, 'resend', false, false, 300, 60, 5, 10, 5, 30)`)), /at least one way/);
    await assert.rejects(asUser(db, owner, () => db.query(
      `select public.set_otp_settings('ping_africa', 'ping_africa', 'resend', true, true, 300, 60, 5, 10, 5, 30)`)), /check/);
    await asUser(db, owner, () => db.query(`select public.set_otp_settings(${args})`));
    const s = await asUser(db, owner, () => db.query<{ sms_primary: string; sms_fallback: string; resend_after_seconds: number }>(
      `select sms_primary, sms_fallback, resend_after_seconds from public.otp_settings`));
    assert.deepEqual(s.rows[0], { sms_primary: "africastalking", sms_fallback: "ping_africa", resend_after_seconds: 90 });
    const audit = await db.query<{ action: string; details: { before: { sms_primary: string }; after: { sms_primary: string } } }>(
      `select action, details from public.audit_log where action = 'otp.settings_changed'`);
    assert.equal(audit.rows.length, 1);
    assert.equal(audit.rows[0].details.before.sms_primary, "ping_africa");
    assert.equal(audit.rows[0].details.after.sms_primary, "africastalking");
  });

  test("codes and attempts are never readable through the API; admins see delivery totals only", async () => {
    await assert.rejects(asUser(db, member, () => db.query(`select * from public.otp_challenges`)), /permission denied/);
    await assert.rejects(asUser(db, member, () => db.query(`select * from public.otp_verification_attempts`)), /permission denied/);
    await assert.rejects(asUser(db, member, () => db.query(`select * from public.otp_begin('sms', '254712000008', 'h', null)`)), /permission denied/);
    await assert.rejects(asUser(db, member, () => db.query(`select public.auth_user_for_contact('sms', '254711000002')`)), /permission denied/);
    assert.equal((await asUser(db, member, () => db.query(`select * from public.otp_deliveries`))).rows.length, 0);
    assert.equal((await asUser(db, member, () => db.query(`select * from public.otp_summary(24)`))).rows.length, 0);
    const totals = await asUser(db, owner, () => db.query<{ provider: string; sent: number; failed: number; delivered: number }>(
      `select provider, sent, failed, delivered from public.otp_summary(24) where channel = 'sms'`));
    assert.deepEqual(totals.rows, [
      { provider: "africastalking", sent: 1, failed: 0, delivered: 1 },
      { provider: "ping_africa", sent: 0, failed: 1, delivered: 0 },
    ]);
  });
});
