import { describe, test, before } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createAuthUser, freshDb, makeOwner } from "./helpers/db.ts";

// Administrator powers only count in a two-factor (aal2) session. A stolen password is not enough.
describe("administrator powers require two-factor sign-in", () => {
  let db: PGlite;
  let owner: string, reviewer: string, driver: string, submission: string;

  before(async () => {
    db = await freshDb();
    owner = await createAuthUser(db, { name: "Owner", email: "owner@example.com" });
    reviewer = await createAuthUser(db, { name: "Reviewer" });
    driver = await createAuthUser(db, { name: "Driver" });
    await makeOwner(db, owner);
    await asUser(db, owner, () => db.query(`select public.set_admin_role($1, 'reviewer')`, [reviewer]));
    submission = await asUser(db, driver, async () => {
      const s = (await db.query<{ id: string }>(
        `insert into public.verification_submissions (user_id, country_code, capability) values ($1, 'KE', 'identity') returning id`,
        [driver])).rows[0].id;
      for (const t of ["national_id_front", "national_id_back"]) {
        await db.query(
          `insert into public.verification_documents (submission_id, document_type, storage_path) values ($1, $2, $3)`,
          [s, t, `${driver}/${s}/${t}.jpg`]);
      }
      await db.query(`update public.verification_submissions set status = 'pending' where id = $1`, [s]);
      return s;
    });
  });

  test("without the second factor an admin is treated as an ordinary user", async () => {
    await asUser(db, owner, async () => {
      const flags = (await db.query<{ admin: boolean; reviewer: boolean; mfa: boolean }>(
        `select public.is_admin() admin, public.is_reviewer() reviewer, public.session_has_mfa() mfa`)).rows[0];
      assert.deepEqual(flags, { admin: false, reviewer: false, mfa: false });
      assert.equal((await db.query(`select * from public.audit_log`)).rows.length, 0, "audit log hidden");
      assert.equal((await db.query(`select id from public.profiles`)).rows.length, 1, "only their own profile");
      assert.equal((await db.query(`select id from public.verification_submissions`)).rows.length, 0, "queue hidden");
      await assert.rejects(db.query(`select public.set_admin_role($1, 'admin')`, [driver]), /Only the platform owner/);
    }, "aal1");
  });

  test("without the second factor a reviewer cannot decide submissions", async () => {
    await asUser(db, reviewer, async () => {
      await assert.rejects(db.query(`select public.review_submission($1, true)`, [submission]), /Only reviewers/);
      assert.equal((await db.query(`select id from public.verification_documents`)).rows.length, 0, "documents hidden");
    }, "aal1");
  });

  test("an admin can still see their own admin row, so the site can ask for the second factor", async () => {
    const rows = await asUser(db, reviewer, () => db.query<{ role: string }>(`select role from public.platform_admins`), "aal1");
    assert.deepEqual(rows.rows, [{ role: "reviewer" }]);
  });

  test("with the second factor the same accounts regain their powers", async () => {
    await asUser(db, reviewer, async () => {
      assert.equal((await db.query(`select id from public.verification_submissions`)).rows.length, 1);
      await db.query(`select public.review_submission($1, true)`, [submission]);
    });
    await asUser(db, owner, async () => {
      const actions = (await db.query<{ action: string }>(`select action from public.audit_log order by id`)).rows.map((r) => r.action);
      assert.deepEqual(actions, ["admin.role_set", "verification.approved"]);
    });
  });

  test("server-side lookups (no signed-in user) are unaffected", async () => {
    const r = await db.query<{ role: string }>(`select public.admin_role_of($1) role`, [owner]);
    assert.equal(r.rows[0].role, "platform_owner");
  });
});
