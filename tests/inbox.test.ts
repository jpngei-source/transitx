import { describe, test, before } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createAuthUser, freshDb, makeOwner } from "./helpers/db.ts";
import { addVehicle, approve, one, publish, request, rows } from "./helpers/rides.ts";

type Notice = { kind: string; booking_id: string; data: Record<string, unknown>; read_at: string | null };
const inbox = (db: PGlite, user: string) =>
  asUser(db, user, () => rows<Notice>(db, `select kind, booking_id, data, read_at from public.notifications order by created_at, kind`));
const send = (db: PGlite, user: string, booking: string, body: string) =>
  asUser(db, user, () => db.query(`insert into public.messages (booking_id, sender_id, body) values ($1, $2, $3)`, [booking, user, body]));

describe("inbox and chat", () => {
  let db: PGlite;
  let driver: string, amina: string, brian: string, outsider: string;
  let journey: string, booking: string;

  before(async () => {
    db = await freshDb();
    const owner = await createAuthUser(db, { name: "Owner", email: "owner@example.com" });
    driver = await createAuthUser(db, { name: "Otieno", phone: "254711000001" });
    amina = await createAuthUser(db, { name: "Amina", phone: "254711000002" });
    brian = await createAuthUser(db, { name: "Brian", phone: "254711000003" });
    outsider = await createAuthUser(db, { name: "Outsider" });
    await makeOwner(db, owner);
    await approve(db, owner, driver, "identity");
    await approve(db, owner, driver, "share_private_journeys");
    journey = await publish(db, driver, await addVehicle(db, driver));
    booking = await request(db, amina, journey, 1);
  });

  test("a seat request notifies the driver, with what they need to decide", async () => {
    const n = await inbox(db, driver);
    assert.equal(n.length, 1);
    assert.equal(n[0].kind, "booking_requested");
    assert.equal(n[0].booking_id, booking);
    assert.equal(n[0].data.passenger_name, "Amina");
    assert.equal(n[0].data.pickup, "Roysambu footbridge");
    assert.ok(n[0].data.respond_by);
    assert.equal(n[0].data.to, "driver");
    assert.equal((await inbox(db, amina)).length, 0, "the passenger is not notified of their own request");
  });

  test("the driver's answer notifies the passenger", async () => {
    await asUser(db, driver, () => db.query(`select public.respond_to_booking($1, true)`, [booking]));
    const n = await inbox(db, amina);
    assert.deepEqual(n.map((x) => x.kind), ["booking_confirmed"]);
    assert.equal(n[0].data.driver_name, "Otieno");
    assert.equal(n[0].data.to, "passenger");

    const b2 = await request(db, brian, journey, 1);
    await asUser(db, driver, () => db.query(`select public.respond_to_booking($1, false, 'Full of luggage')`, [b2]));
    const nb = await inbox(db, brian);
    assert.deepEqual(nb.map((x) => x.kind), ["booking_declined"]);
    assert.equal(nb[0].data.reason, "Full of luggage");
  });

  test("expiry tells both sides", async () => {
    const b3 = await request(db, brian, journey, 1, "brian-second-request");
    await db.query(`update public.bookings set respond_by = now() - interval '1 minute' where id = $1`, [b3]);
    await asUser(db, driver, () => db.query(`select * from public.journey_passengers($1)`, [journey]));
    assert.ok((await inbox(db, brian)).some((x) => x.kind === "booking_expired" && x.booking_id === b3 && x.data.to === "passenger"));
    assert.ok((await inbox(db, driver)).some((x) => x.kind === "booking_expired" && x.booking_id === b3 && x.data.to === "driver"));
  });

  test("passenger and driver can chat on their booking; nobody else can read or write", async () => {
    await send(db, amina, booking, "I'll be at the footbridge in a red jacket.");
    await send(db, driver, booking, "Great, see you at 7.");
    const seen = await asUser(db, amina, () => rows<{ body: string }>(db, `select body from public.messages order by created_at`));
    assert.deepEqual(seen.map((m) => m.body), ["I'll be at the footbridge in a red jacket.", "Great, see you at 7."]);

    await asUser(db, outsider, async () => {
      assert.equal((await rows(db, `select id from public.messages`)).length, 0);
      assert.equal((await rows(db, `select * from public.booking_chat_header($1)`, [booking])).length, 0);
    });
    await assert.rejects(send(db, outsider, booking, "hello"), /row-level security/);
    await assert.rejects(send(db, brian, booking, "hello"), /row-level security/, "another passenger on the same journey");
    await assert.rejects(asUser(db, amina, () => db.query(
      `insert into public.messages (booking_id, sender_id, body) values ($1, $2, 'pretending')`, [booking, driver])),
      /row-level security/, "cannot send as someone else");
    await assert.rejects(send(db, amina, booking, "   "), /check constraint/);
  });

  test("a chat raises one unread notice at a time, cleared by opening the chat", async () => {
    await send(db, driver, booking, "Running 5 minutes late.");
    const notices = (await inbox(db, amina)).filter((x) => x.kind === "new_message");
    assert.equal(notices.length, 1, "two messages from the driver, one notice");
    assert.equal(notices[0].data.sender_name, "Otieno");

    const header = await asUser(db, amina, () => one<{ my_role: string; other_name: string; can_send: boolean }>(
      db, `select my_role, other_name, can_send from public.booking_chat_header($1)`, [booking]));
    assert.deepEqual(header, { my_role: "passenger", other_name: "Otieno", can_send: true });

    await asUser(db, amina, () => db.query(`select public.mark_chat_read($1)`, [booking]));
    assert.ok((await inbox(db, amina)).filter((x) => x.kind === "new_message").every((x) => x.read_at));
    const unread = await asUser(db, amina, () => rows(db, `select id from public.messages where sender_id <> $1 and read_at is null`, [amina]));
    assert.equal(unread.length, 0);
    const mine = await asUser(db, amina, () => rows<{ read_at: string | null }>(
      db, `select read_at from public.messages where sender_id = $1`, [amina]));
    assert.equal(mine[0].read_at, null, "her own message stays unread until the driver opens the chat");
  });

  test("notifications and messages can only be marked read, not rewritten", async () => {
    await asUser(db, driver, async () => {
      assert.ok((await one<{ n: number }>(db, `select public.mark_notifications_read() n`)).n >= 1);
      await assert.rejects(db.query(`update public.notifications set kind = 'booking_confirmed'`), /permission denied/);
      await assert.rejects(db.query(`update public.messages set body = 'edited' where sender_id = $1`, [driver]), /permission denied/);
      await assert.rejects(db.query(`delete from public.messages`), /permission denied/);
    });
    assert.equal((await inbox(db, driver)).filter((x) => !x.read_at).length, 0);
    assert.ok((await inbox(db, amina)).some((x) => x.kind === "booking_confirmed" && !x.read_at), "marking one person's notices leaves others alone");
    await asUser(db, outsider, async () => {
      assert.equal((await rows(db, `select id from public.notifications`)).length, 0);
    });
  });

  test("cancelling closes the chat and tells the other side", async () => {
    await asUser(db, amina, () => db.query(`select public.cancel_booking($1, 'Plans changed')`, [booking]));
    const n = await inbox(db, driver);
    const last = n.find((x) => x.kind === "booking_cancelled_by_passenger");
    assert.ok(last);
    assert.equal(last.data.reason, "Plans changed");
    await assert.rejects(send(db, amina, booking, "Sorry!"), /row-level security/);
    const header = await asUser(db, driver, () => one<{ can_send: boolean; my_role: string }>(
      db, `select can_send, my_role from public.booking_chat_header($1)`, [booking]));
    assert.deepEqual(header, { can_send: false, my_role: "driver" });
    const history = await asUser(db, driver, () => rows(db, `select id from public.messages where booking_id = $1`, [booking]));
    assert.equal(history.length, 3, "the conversation stays readable");
  });

  test("when the driver cancels the journey, every passenger hears", async () => {
    const b = await request(db, brian, journey, 1, "brian-third-request");
    await asUser(db, driver, () => db.query(`select public.cancel_journey($1, 'Car broke down')`, [journey]));
    const n = (await inbox(db, brian)).find((x) => x.booking_id === b && x.kind === "booking_cancelled_by_driver");
    assert.ok(n);
    assert.equal(n.data.reason, "Car broke down");
  });
});
