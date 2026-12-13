import { describe, test, before } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createAuthUser, freshDb, makeOwner } from "./helpers/db.ts";
import { one } from "./helpers/rides.ts";

type Info = { latest_app_version: string; download_url: string | null };

describe("app updates: the latest version and download link every phone checks", () => {
  let db: PGlite;
  let owner: string, rider: string;

  before(async () => {
    db = await freshDb();
    owner = await createAuthUser(db, { name: "Owner", email: "owner@example.com" });
    rider = await createAuthUser(db, { name: "Rider", phone: "254711000009" });
    await makeOwner(db, owner);
  });

  test("anyone, signed in or not, can read the latest version and download link", async () => {
    await db.query(`set role anon`);
    try {
      const info = await one<Info>(db, `select * from public.app_update_info()`);
      assert.equal(info.latest_app_version, "1.0.0");
      assert.match(info.download_url ?? "", /^https:\/\//);
    } finally {
      await db.query(`reset role`);
    }
  });

  test("only the owner can raise the version; it must look like 1.0.1; the change is audited", async () => {
    await assert.rejects(asUser(db, rider, () => db.query(`select public.set_latest_app_version('9.9.9')`)), /Only the platform owner/);
    await assert.rejects(asUser(db, owner, () => db.query(`select public.set_latest_app_version('v2')`)), /three numbers/);
    await asUser(db, owner, () => db.query(`select public.set_latest_app_version(' 1.0.1 ')`));
    assert.equal((await one<Info>(db, `select * from public.app_update_info()`)).latest_app_version, "1.0.1");
    const audit = await one<{ details: { before: string; after: string } }>(db,
      `select details from public.audit_log where action = 'app.latest_version_changed' order by id desc limit 1`);
    assert.deepEqual(audit.details, { before: "1.0.0", after: "1.0.1" });
  });

  test("people can't write the setting directly", async () => {
    await asUser(db, rider, () => db.query(`update public.launch_settings set latest_app_version = '5.0.0' where id = 1`).catch(() => undefined));
    assert.equal((await one<Info>(db, `select * from public.app_update_info()`)).latest_app_version, "1.0.1");
  });
});
