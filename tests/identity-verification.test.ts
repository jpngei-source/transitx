import { describe, test, before } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createAuthUser, freshDb, makeOwner } from "./helpers/db.ts";

const one = async <T>(db: PGlite, sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows[0];

describe("sign-up", () => {
  let db: PGlite;
  before(async () => (db = await freshDb()));

  test("creates a profile and passenger role from the auth account", async () => {
    const id = await createAuthUser(db, { name: "  Wanjiku  ", phone: "254712345678" });
    const p = await one<{ display_name: string; phone: string; contact_verified_at: Date | null }>(
      db, `select display_name, phone, contact_verified_at from public.profiles where id = $1`, [id]);
    assert.equal(p.display_name, "Wanjiku");
    assert.equal(p.phone, "254712345678");
    assert.ok(p.contact_verified_at, "contact verified when the phone was confirmed by OTP");
    const roles = await db.query(`select role from public.user_roles where user_id = $1`, [id]);
    assert.deepEqual(roles.rows, [{ role: "passenger" }]);
    assert.equal((await one<{ b: string }>(db, `select public.trust_badge($1) b`, [id])).b, "contact_verified");
  });

  test("an account created without a name gets the app's placeholder name", async () => {
    const res = await db.query<{ id: string }>(`insert into auth.users (email) values ('noname@example.com') returning id`);
    const p = await one<{ display_name: string }>(db, `select display_name from public.profiles where id = $1`, [res.rows[0].id]);
    // Must match PLACEHOLDER_NAME in apps/mobile/src/auth/AuthProvider.tsx, which asks for a real name.
    assert.equal(p.display_name, "Sojona user");
  });

  test("an unconfirmed account is Basic until the code is confirmed", async () => {
    const id = await createAuthUser(db, { email: "a@example.com", confirmed: false });
    assert.equal((await one<{ b: string }>(db, `select public.trust_badge($1) b`, [id])).b, "basic");
    await db.query(`update auth.users set email_confirmed_at = now() where id = $1`, [id]);
    assert.equal((await one<{ b: string }>(db, `select public.trust_badge($1) b`, [id])).b, "contact_verified");
  });

  test("users read and edit only their own profile, and cannot self-verify", async () => {
    const a = await createAuthUser(db, { name: "A" });
    const b = await createAuthUser(db, { name: "B" });
    await asUser(db, a, async () => {
      const visible = await db.query(`select id from public.profiles`);
      assert.deepEqual(visible.rows.map((r: any) => r.id), [a]);
      await db.query(`update public.profiles set display_name = 'Amina', current_mode = 'provide' where id = $1`, [a]);
      await assert.rejects(
        db.query(`update public.profiles set identity_verified_at = now() where id = $1`, [a]),
        /cannot be changed/);
      const changed = await db.query(`update public.profiles set display_name = 'x' where id = $1 returning id`, [b]);
      assert.equal(changed.rows.length, 0, "another user's profile is invisible to updates");
    });
    assert.equal((await one<{ n: string }>(db, `select display_name n from public.profiles where id = $1`, [a])).n, "Amina");
  });

  test("users can add customer roles but not provider roles", async () => {
    const a = await createAuthUser(db);
    await asUser(db, a, async () => {
      await db.query(`insert into public.user_roles (user_id, role) values ($1, 'cargo_customer')`, [a]);
      await assert.rejects(db.query(`insert into public.user_roles (user_id, role) values ($1, 'cargo_provider')`, [a]));
    });
  });
});

describe("platform owner and administrators", () => {
  let db: PGlite;
  let owner: string, admin: string, someone: string;
  before(async () => {
    db = await freshDb();
    owner = await createAuthUser(db, { name: "Owner" });
    admin = await createAuthUser(db, { name: "Admin" });
    someone = await createAuthUser(db, { name: "Someone" });
    await makeOwner(db, owner);
  });

  test("the owner cannot be created, changed or removed outside an owner transfer", async () => {
    await assert.rejects(db.query(`insert into public.platform_admins (user_id, role) values ($1, 'platform_owner')`, [someone]), /owner transfer/);
    await assert.rejects(db.query(`delete from public.platform_admins where user_id = $1`, [owner]), /owner transfer/);
    await assert.rejects(db.query(`update public.platform_admins set role = 'admin' where user_id = $1`, [owner]), /owner transfer/);
  });

  test("there can only ever be one owner", async () => {
    await assert.rejects(makeOwner(db, someone), /duplicate key|unique/);
  });

  test("only the owner manages administrators, and every change is audited", async () => {
    await asUser(db, owner, () => db.query(`select public.set_admin_role($1, 'admin')`, [admin]));
    await asUser(db, admin, async () => {
      await assert.rejects(db.query(`select public.set_admin_role($1, 'reviewer')`, [someone]), /Only the platform owner/);
      await assert.rejects(db.query(`select public.remove_admin($1)`, [owner]), /Only the platform owner/);
    });
    await asUser(db, owner, async () => {
      await assert.rejects(db.query(`select public.set_admin_role($1, 'platform_owner')`, [admin]), /owner transfer/);
      await assert.rejects(db.query(`select public.remove_admin($1)`, [owner]), /owner transfer/);
    });
    const log = await db.query(`select actor_id, action, entity_id from public.audit_log where action like 'admin.%'`);
    assert.deepEqual(log.rows, [{ actor_id: owner, action: "admin.role_set", entity_id: admin }]);
  });

  test("users cannot write platform_admins directly", async () => {
    await asUser(db, someone, async () => {
      await assert.rejects(db.query(`insert into public.platform_admins (user_id, role) values ($1, 'admin')`, [someone]));
    });
  });

  test("the audit log cannot be edited or deleted, even by the database owner", async () => {
    await assert.rejects(db.query(`update public.audit_log set action = 'x'`), /append-only/);
    await assert.rejects(db.query(`delete from public.audit_log`), /append-only/);
    await assert.rejects(db.query(`truncate public.audit_log`), /append-only/);
  });

  test("ordinary users cannot read the audit log", async () => {
    const rows = await asUser(db, someone, () => db.query(`select * from public.audit_log`));
    assert.equal(rows.rows.length, 0);
  });
});

describe("progressive verification", () => {
  let db: PGlite;
  let owner: string, reviewer: string, driver: string, other: string;
  before(async () => {
    db = await freshDb();
    owner = await createAuthUser(db, { name: "Owner" });
    reviewer = await createAuthUser(db, { name: "Reviewer" });
    driver = await createAuthUser(db, { name: "Driver" });
    other = await createAuthUser(db, { name: "Other" });
    await makeOwner(db, owner);
    await asUser(db, owner, () => db.query(`select public.set_admin_role($1, 'reviewer')`, [reviewer]));
  });

  const newDraft = (user: string, capability = "share_private_journeys") =>
    asUser(db, user, async () =>
      (await one<{ id: string }>(db,
        `insert into public.verification_submissions (user_id, country_code, capability) values ($1, 'KE', $2) returning id`,
        [user, capability])).id);

  const addDoc = (user: string, submission: string, type: string, expires?: string) =>
    asUser(db, user, () => db.query(
      `insert into public.verification_documents (submission_id, document_type, storage_path, expires_on) values ($1, $2, $3, $4)`,
      [submission, type, `${user}/${submission}/${type}.jpg`, expires ?? null]));

  const submit = (user: string, submission: string) =>
    asUser(db, user, () => db.query(`update public.verification_submissions set status = 'pending' where id = $1`, [submission]));

  test("a submission cannot start as pending or approved", async () => {
    await asUser(db, driver, async () => {
      await assert.rejects(db.query(
        `insert into public.verification_submissions (user_id, country_code, capability, status) values ($1, 'KE', 'identity', 'approved')`,
        [driver]), /start as drafts/);
    });
  });

  test("full flow: draft, missing documents, submit, approve, capability granted", async () => {
    const s = await newDraft(driver);
    await addDoc(driver, s, "driving_licence", "2028-05-31");
    await assert.rejects(submit(driver, s), /every required document/);
    await addDoc(driver, s, "vehicle_registration");
    await addDoc(driver, s, "motor_insurance", "2027-03-31");
    await submit(driver, s);

    assert.equal((await one<{ b: string }>(db, `select public.trust_badge($1) b`, [driver])).b, "provider_pending");
    assert.equal((await one<{ ok: boolean }>(db, `select public.has_capability($1, 'share_private_journeys') ok`, [driver])).ok, false);

    await asUser(db, driver, async () => {
      await assert.rejects(db.query(`update public.verification_submissions set status = 'approved' where id = $1`, [s]), /cannot change/);
      await assert.rejects(db.query(`select public.review_submission($1, true)`, [s]), /Only reviewers/);
      await assert.rejects(db.query(`insert into public.verification_documents (submission_id, document_type, storage_path) values ($1, 'extra', 'x')`, [s]));
    });

    await asUser(db, reviewer, () => db.query(`select public.review_submission($1, true)`, [s]));
    const row = await one<{ status: string; expires_at: Date; reviewed_by: string }>(db,
      `select status, expires_at, reviewed_by from public.verification_submissions where id = $1`, [s]);
    assert.equal(row.status, "approved");
    assert.equal(row.reviewed_by, reviewer);
    assert.equal(row.expires_at.toISOString().slice(0, 10), "2027-03-31", "expires with the earliest document");
    assert.equal((await one<{ ok: boolean }>(db, `select public.has_capability($1, 'share_private_journeys') ok`, [driver])).ok, true);
    assert.equal((await one<{ b: string }>(db, `select public.trust_badge($1) b`, [driver])).b, "contact_verified",
      "Fully compliant also needs the ID approved");
    const id = await newDraft(driver, "identity");
    await addDoc(driver, id, "national_id_front");
    await addDoc(driver, id, "national_id_back");
    await submit(driver, id);
    await asUser(db, reviewer, () => db.query(`select public.review_submission($1, true)`, [id]));
    assert.equal((await one<{ b: string }>(db, `select public.trust_badge($1) b`, [driver])).b, "provider_verified");

    const audit = await one<{ action: string; actor_id: string }>(db,
      `select action, actor_id from public.audit_log where entity_id = $1`, [s]);
    assert.deepEqual(audit, { action: "verification.approved", actor_id: reviewer });
  });

  test("an expired approval no longer grants the capability", async () => {
    await db.query(`update public.verification_submissions set expires_at = now() - interval '1 day'
                     where user_id = $1 and capability = 'share_private_journeys'`, [driver]);
    assert.equal((await one<{ ok: boolean }>(db, `select public.has_capability($1, 'share_private_journeys') ok`, [driver])).ok, false);
  });

  test("rejection needs a reason, and the user can start again", async () => {
    const s = await newDraft(other, "identity");
    await addDoc(other, s, "national_id_front");
    await addDoc(other, s, "national_id_back");
    await submit(other, s);
    await asUser(db, reviewer, async () => {
      await assert.rejects(db.query(`select public.review_submission($1, false, '  ')`, [s]), /needs a reason/);
      await db.query(`select public.review_submission($1, false, 'Photo of ID is blurred')`, [s]);
    });
    const r = await asUser(db, other, () => one<{ status: string; rejection_reason: string }>(db,
      `select status, rejection_reason from public.verification_submissions where id = $1`, [s]));
    assert.deepEqual(r, { status: "rejected", rejection_reason: "Photo of ID is blurred" });
    await asUser(db, other, () => db.query(`update public.verification_submissions set status = 'draft' where id = $1`, [s]));
  });

  test("approving identity marks the profile identity-verified", async () => {
    const u = await createAuthUser(db, { name: "Idris" });
    const s = await newDraft(u, "identity");
    await addDoc(u, s, "national_id_front");
    await addDoc(u, s, "national_id_back");
    await submit(u, s);
    await asUser(db, reviewer, () => db.query(`select public.review_submission($1, true)`, [s]));
    assert.equal((await one<{ b: string }>(db, `select public.trust_badge($1) b`, [u])).b, "identity_verified");
  });

  test("reviewers cannot approve their own submissions", async () => {
    const s = await newDraft(reviewer, "identity");
    await addDoc(reviewer, s, "national_id_front");
    await addDoc(reviewer, s, "national_id_back");
    await submit(reviewer, s);
    await asUser(db, reviewer, async () => {
      await assert.rejects(db.query(`select public.review_submission($1, true)`, [s]), /own submissions/);
    });
  });

  test("users never see each other's submissions or documents", async () => {
    await asUser(db, other, async () => {
      const subs = await db.query(`select user_id from public.verification_submissions`);
      assert.ok(subs.rows.every((r: any) => r.user_id === other));
      const docs = await db.query(
        `select d.id from public.verification_documents d join public.verification_submissions s on s.id = d.submission_id where s.user_id <> $1`,
        [other]);
      assert.equal(docs.rows.length, 0);
    });
  });

  test("only one live submission per capability", async () => {
    const u = await createAuthUser(db);
    await newDraft(u, "carry_cargo_for_hire");
    await assert.rejects(newDraft(u, "carry_cargo_for_hire"), /duplicate key|unique/);
  });
});

describe("payment intents", () => {
  let db: PGlite;
  before(async () => (db = await freshDb()));

  test("users read only their own payments and cannot write them", async () => {
    const a = await createAuthUser(db);
    const b = await createAuthUser(db);
    const insert = `insert into public.payment_intents (user_id, provider, environment, amount, currency, payer_phone, reference, description)
                    values ($1, 'mpesa-daraja', 'sandbox', 100, 'KES', '254712345678', 'R', 'D') returning id`;
    await db.query(insert, [a]);
    await db.query(insert, [b]);
    await asUser(db, a, async () => {
      const rows = await db.query(`select user_id from public.payment_intents`);
      assert.deepEqual(rows.rows, [{ user_id: a }]);
      await assert.rejects(db.query(insert, [a]));
    });
  });

  test("a final payment status can never change", async () => {
    const a = await createAuthUser(db);
    const { id } = await one<{ id: string }>(db,
      `insert into public.payment_intents (user_id, provider, environment, amount, currency, payer_phone, reference, description)
       values ($1, 'mpesa-daraja', 'sandbox', 100, 'KES', '254712345678', 'R', 'D') returning id`, [a]);
    await db.query(`update public.payment_intents set status = 'failed' where id = $1`, [id]);
    await assert.rejects(db.query(`update public.payment_intents set status = 'succeeded' where id = $1`, [id]), /already failed/);
  });
});
