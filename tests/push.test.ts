import { describe, test, before } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createAuthUser, freshDb } from "./helpers/db.ts";
import { one, rows } from "./helpers/rides.ts";
import { expoMessages, pushText } from "../supabase/functions/_shared/push/text.ts";

const TOKEN_A = "ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]";
const TOKEN_B = "ExponentPushToken[bbbbbbbbbbbbbbbbbbbbbb]";

describe("push alerts: phones register, worthwhile notifications are queued for the push sender", () => {
  let db: PGlite;
  let rider: string, passenger: string;
  const register = (who: string, token: string) =>
    asUser(db, who, () => db.query(`select public.register_push_token($1, 'android')`, [token]));
  const notify = async (who: string, kind: string, data: object = {}) =>
    (await one<{ id: string }>(db, `insert into public.notifications (user_id, kind, data) values ($1, $2, $3) returning id`, [who, kind, data])).id;
  const queued = async (notification: string) =>
    (await rows(db, `select 1 from public.push_outbox where notification_id = $1`, [notification])).length;

  before(async () => {
    db = await freshDb();
    rider = await createAuthUser(db, { name: "Kamau", phone: "254711000010" });
    passenger = await createAuthUser(db, { name: "Amina", phone: "254711000002" });
  });

  test("nothing is queued for someone without a registered phone", async () => {
    assert.equal(await queued(await notify(rider, "ride_requested", { pickup: "Westlands", dropoff: "CBD" })), 0);
  });

  test("a registered phone gets ride requests queued, but not Inbox-only kinds", async () => {
    await register(rider, TOKEN_A);
    assert.equal(await queued(await notify(rider, "ride_requested", { pickup: "Westlands", dropoff: "CBD", vehicle_class: "motorbike" })), 1);
    assert.equal(await queued(await notify(rider, "road_help_requested", { name: "Amina", category: "mechanic" })), 1);
    assert.equal(await queued(await notify(rider, "account_case_closed", { note: "ok" })), 0, "Inbox only");
  });

  test("a shared phone alerts whoever signed in last; signing out forgets it", async () => {
    await register(passenger, TOKEN_A);
    const owner = await one<{ user_id: string }>(db, `select user_id from public.push_tokens where token = $1`, [TOKEN_A]);
    assert.equal(owner.user_id, passenger);
    assert.equal(await queued(await notify(rider, "ride_requested", {})), 0, "the rider no longer has a phone here");
    await register(rider, TOKEN_B);
    await asUser(db, rider, () => db.query(`select public.forget_push_token($1)`, [TOKEN_A]));
    assert.equal((await rows(db, `select 1 from public.push_tokens where token = $1`, [TOKEN_A])).length, 1, "can't forget someone else's phone");
    await asUser(db, rider, () => db.query(`select public.forget_push_token($1)`, [TOKEN_B]));
    assert.equal((await rows(db, `select 1 from public.push_tokens where user_id = $1`, [rider])).length, 0);
  });

  test("only real Expo tokens are accepted, and nobody reads tokens or the queue directly", async () => {
    await assert.rejects(register(rider, "not-a-token"));
    // Either refused outright or filtered to nothing: never someone's token.
    const seen = (sql: string) => asUser(db, passenger, () => rows(db, sql)).then((r) => r.length, () => 0);
    assert.equal(await seen(`select * from public.push_tokens`), 0);
    assert.equal(await seen(`select * from public.push_outbox`), 0);
  });

  test("every kind the database pushes has a short English and Kiswahili text", async () => {
    const kinds = (await one<{ k: string }>(db, `select pg_get_functiondef('public.push_worthy(text)'::regprocedure) k`)).k
      .match(/'([a-z_]+)'/g)!.map((x) => x.slice(1, -1)).filter((k) => k !== "public");
    assert.ok(kinds.length > 20);
    for (const kind of kinds) {
      for (const lang of ["en", "sw"] as const) {
        const t = pushText({ id: "x", kind, data: {} }, lang);
        assert.ok(t && t.title && t.body.length <= 178, `${kind} ${lang}`);
      }
    }
  });

  test("a ride request rings loudly and opens the request when tapped", () => {
    const [m] = expoMessages({ id: "n1", kind: "ride_requested", data: { pickup: "Westlands", dropoff: "Nairobi CBD", vehicle_class: "motorbike" } }, "sw", [TOKEN_A]);
    assert.deepEqual([m.title, m.body, m.channelId, m.data], ["Ombi jipya la boda boda", "Westlands → Nairobi CBD. Fungua Sojona ukubali.", "requests", { notification_id: "n1", kind: "ride_requested" }]);
    assert.equal(pushText({ id: "n2", kind: "wallet_credited", data: { amount_minor: 5000 } }, "en")!.channel, "default");
    assert.equal(expoMessages({ id: "n3", kind: "account_warning", data: {} }, "en", [TOKEN_A]).length, 0);
  });
});
