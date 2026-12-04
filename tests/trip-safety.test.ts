import { describe, test, before } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createAuthUser, freshDb, makeOwner } from "./helpers/db.ts";
import { HOUR, addVehicle, approve, one, publish, request, rows } from "./helpers/rides.ts";

const asAnon = async <T>(db: PGlite, fn: () => Promise<T>) => {
  await db.exec(`set role anon`);
  try { return await fn(); } finally { await db.exec(`reset role`); }
};
const kinds = (db: PGlite, user: string) =>
  asUser(db, user, async () => (await rows<{ kind: string }>(db,
    `select kind from public.notifications order by created_at, kind`)).map((n) => n.kind));

describe("trip safety", () => {
  let db: PGlite;
  let owner: string, driver: string, amina: string, brian: string, outsider: string;
  let journey: string, aminaBooking: string, brianBooking: string;

  before(async () => {
    db = await freshDb();
    owner = await createAuthUser(db, { name: "Owner", email: "owner@example.com" });
    driver = await createAuthUser(db, { name: "Otieno", phone: "254711000001" });
    amina = await createAuthUser(db, { name: "Amina", phone: "254711000002" });
    brian = await createAuthUser(db, { name: "Brian", phone: "254711000003" });
    outsider = await createAuthUser(db, { name: "Outsider" });
    await makeOwner(db, owner);
    await approve(db, owner, driver, "identity");
    await approve(db, owner, driver, "share_private_journeys");
    journey = await publish(db, driver, await addVehicle(db, driver));
    aminaBooking = await request(db, amina, journey, 1);
    brianBooking = await request(db, brian, journey, 1);
    await asUser(db, driver, () => db.query(`select public.respond_to_booking($1, true)`, [aminaBooking]));
  });

  test("a shared link shows the trip to anyone holding it, without phone numbers", async () => {
    const link = await asUser(db, amina, () => one<{ token: string; expires_at: string }>(
      db, `select * from public.share_trip($1)`, [journey]));
    assert.equal(link.token.length, 64);
    const again = await asUser(db, amina, () => one<{ token: string }>(db, `select * from public.share_trip($1)`, [journey]));
    assert.equal(again.token, link.token, "sharing twice gives the same link");

    const seen = await asAnon(db, () => one<Record<string, unknown>>(db, `select * from public.shared_trip($1)`, [link.token]));
    assert.equal(seen.sharer_name, "Amina");
    assert.equal(seen.sharer_role, "passenger");
    assert.equal(seen.driver_name, "Otieno");
    assert.equal(seen.vehicle, "Silver Toyota Axio");
    assert.equal(seen.plate, "KDA123A", "a confirmed passenger's link shows the plate");
    assert.equal(seen.pickup_name, "Roysambu footbridge");
    assert.ok(!Object.keys(seen).some((k) => k.includes("phone")));

    const brianLink = await asUser(db, brian, () => one<{ token: string }>(db, `select * from public.share_trip($1)`, [journey]));
    const brianSeen = await asAnon(db, () => one<{ plate: string | null }>(db, `select plate from public.shared_trip($1)`, [brianLink.token]));
    assert.equal(brianSeen.plate, null, "an unanswered request does not reveal the plate");

    assert.equal((await asAnon(db, () => rows(db, `select * from public.shared_trip($1)`, ["0".repeat(64)]))).length, 0);
    await assert.rejects(asUser(db, outsider, () => db.query(`select * from public.share_trip($1)`, [journey])), /Trip not found/);
    await assert.rejects(asAnon(db, () => db.query(`select * from public.share_trip($1)`, [journey])), /permission denied/);
    await asUser(db, outsider, async () => {
      assert.equal((await rows(db, `select token from public.trip_shares`)).length, 0, "links are private to their maker");
    });

    assert.equal((await asUser(db, brian, () => one<{ n: number }>(db, `select public.stop_sharing_trip($1) n`, [journey]))).n, 1);
    assert.equal((await asAnon(db, () => rows(db, `select * from public.shared_trip($1)`, [brianLink.token]))).length, 0);
  });

  test("the driver starts the journey from an hour before departure; unanswered requests lapse", async () => {
    await assert.rejects(asUser(db, driver, () => db.query(`select public.start_journey($1)`, [journey])), /one hour before/);
    await db.query(`update public.journeys set departs_at = now() + interval '30 minutes', arrives_at = now() + interval '2 hours' where id = $1`, [journey]);
    await assert.rejects(asUser(db, amina, () => db.query(`select public.start_journey($1)`, [journey])), /Journey not found/);

    const onBoard = await asUser(db, driver, () => one<{ n: number }>(db, `select public.start_journey($1) n`, [journey]));
    assert.equal(onBoard.n, 1);
    const state = await one<{ status: string; seats_held: number; seats_booked: number }>(
      db, `select status, seats_held, seats_booked from public.journeys where id = $1`, [journey]);
    assert.deepEqual(state, { status: "in_progress", seats_held: 0, seats_booked: 1 });
    assert.equal((await one<{ status: string }>(db, `select status from public.bookings where id = $1`, [brianBooking])).status, "expired");
    assert.ok((await kinds(db, amina)).includes("trip_started"));
    await assert.rejects(asUser(db, amina, () => db.query(`select public.cancel_booking($1)`, [aminaBooking])), /already started/);
    await assert.rejects(asUser(db, driver, () => db.query(`select public.start_journey($1)`, [journey])), /already started/);
  });

  test("emergency contacts are private and limited to three", async () => {
    await asUser(db, amina, async () => {
      await assert.rejects(db.query(`insert into public.emergency_contacts (name, phone) values ('Bad', '0722000005')`), /check constraint/);
      for (const [name, phone] of [["Mum", "254722000001"], ["Juma", "254722000002"], ["Office", "254110000003"]]) {
        await db.query(`insert into public.emergency_contacts (name, phone) values ($1, $2)`, [name, phone]);
        if (name === "Mum") {
          await assert.rejects(db.query(`insert into public.emergency_contacts (name, phone) values ('Mum again', $1)`, [phone]), /duplicate key/);
        }
      }
      await assert.rejects(db.query(`insert into public.emergency_contacts (name, phone) values ('Fourth', '254722000004')`), /up to three/);
    });
    await asUser(db, outsider, async () => {
      assert.equal((await rows(db, `select id from public.emergency_contacts`)).length, 0);
      await assert.rejects(db.query(`insert into public.emergency_contacts (user_id, name, phone) values ($1, 'x', '254722000009')`, [amina]),
        /row-level security/);
    });
  });

  test("SOS reaches the safety team, not the other side, and repeat presses update one alert", async () => {
    const id = await asUser(db, amina, () => one<{ id: string }>(db, `select public.raise_sos($1, -1.2, 36.9) id`, [journey]));
    const again = await asUser(db, amina, () => one<{ id: string }>(db, `select public.raise_sos($1, -1.1, 37.0) id`, [journey]));
    assert.equal(again.id, id.id);
    assert.equal((await one<{ lat: number }>(db, `select lat from public.sos_alerts where id = $1`, [id.id])).lat, -1.1);

    const notices = await asUser(db, owner, () => rows<{ kind: string; data: Record<string, unknown> }>(
      db, `select kind, data from public.notifications where kind = 'sos_raised'`));
    assert.equal(notices.length, 1);
    assert.equal(notices[0].data.name, "Amina");
    assert.equal(notices[0].data.role, "passenger");
    assert.ok(!(await kinds(db, driver)).includes("sos_raised"), "the driver is not told");

    const open = await asUser(db, owner, () => rows<{ id: string; plate: string; lat: number }>(db, `select * from public.open_sos_alerts()`));
    assert.deepEqual(open.map((a) => [a.id, a.plate, a.lat]), [[id.id, "KDA123A", -1.1]]);
    await assert.rejects(asUser(db, amina, () => db.query(`select * from public.open_sos_alerts()`)), /Not allowed/);
    await assert.rejects(asUser(db, owner, () => db.query(`select * from public.open_sos_alerts()`), "aal1"), /Not allowed/,
      "the safety team needs two-factor sign-in");
    await assert.rejects(asUser(db, outsider, () => db.query(`select public.raise_sos($1)`, [journey])), /Trip not found/);
    await assert.rejects(asUser(db, amina, () => db.query(`select public.raise_sos($1, 120, 0)`, [journey])), /Location is not valid/);

    await asUser(db, owner, () => db.query(`select public.resolve_sos($1, 'Called her; she is safe')`, [id.id]));
    assert.equal((await asUser(db, owner, () => rows(db, `select * from public.open_sos_alerts()`))).length, 0);
    const audit = await rows<{ action: string }>(db, `select action from public.audit_log where entity = 'sos_alerts' order by at`);
    assert.deepEqual(audit.map((a) => a.action), ["sos.raised", "sos.resolved"]);
    await assert.rejects(asUser(db, amina, () => db.query(`select public.resolve_sos($1)`, [id.id])), /safety team/);

    const without = await asUser(db, brian, () => one<{ id: string }>(db, `select public.raise_sos() id`));
    assert.ok(without.id, "an alert can be raised with no trip and no location");
  });

  test("ending the journey completes bookings and asks both sides for a rating", async () => {
    assert.equal((await asUser(db, driver, () => one<{ n: number }>(db, `select public.complete_journey($1) n`, [journey]))).n, 1);
    assert.equal((await one<{ status: string }>(db, `select status from public.bookings where id = $1`, [aminaBooking])).status, "completed");
    assert.ok((await kinds(db, amina)).includes("trip_completed"));
    assert.ok((await kinds(db, driver)).includes("trip_completed"));
    await assert.rejects(asUser(db, driver, () => db.query(`select public.complete_journey($1)`, [journey])), /under way/);
    await assert.rejects(asUser(db, amina, () => db.query(`select * from public.share_trip($1)`, [journey])), /ended/);
  });

  test("each side rates the other once; averages show only after three ratings", async () => {
    const due = await asUser(db, amina, () => rows<{ booking_id: string; my_role: string; other_name: string }>(
      db, `select * from public.trips_to_rate()`));
    assert.deepEqual(due.map((d) => [d.booking_id, d.my_role, d.other_name]), [[aminaBooking, "passenger", "Otieno"]]);

    await asUser(db, amina, () => db.query(`select public.rate_trip($1, 5, 'Smooth ride, on time')`, [aminaBooking]));
    await asUser(db, driver, () => db.query(`select public.rate_trip($1, 4)`, [aminaBooking]));
    await assert.rejects(asUser(db, amina, () => db.query(`select public.rate_trip($1, 1)`, [aminaBooking])), /already rated/);
    await assert.rejects(asUser(db, amina, () => db.query(`select public.rate_trip($1, 6)`, [aminaBooking])), /one to five/);
    await assert.rejects(asUser(db, brian, () => db.query(`select public.rate_trip($1, 1)`, [brianBooking])), /once it is completed/);
    await assert.rejects(asUser(db, outsider, () => db.query(`select public.rate_trip($1, 1)`, [aminaBooking])), /Trip not found/);
    assert.equal((await asUser(db, amina, () => rows(db, `select * from public.trips_to_rate()`))).length, 0);

    const r = await asUser(db, brian, () => one<{ average: string | null; ratings: number }>(db, `select * from public.user_rating($1)`, [driver]));
    assert.deepEqual(r, { average: null, ratings: 1 }, "one rating is not shown as an average");
    await asUser(db, driver, async () => {
      assert.equal((await rows(db, `select id from public.ratings`)).length, 1, "a driver sees only the rating they gave");
      await assert.rejects(db.query(`insert into public.ratings (booking_id, rater_id, ratee_id, rater_role, stars) values ($1, $2, $3, 'driver', 5)`,
        [aminaBooking, driver, amina]), /permission denied/);
    });

    // Two more completed trips with the same driver make the average visible.
    for (const [i, stars] of [[1, 3], [2, 4]] as const) {
      const rider = await createAuthUser(db, { name: `Rider ${i}` });
      const departs = new Date(Date.now() + (48 + i * 6) * HOUR);
      const j = await publish(db, driver, await addVehicle(db, driver, 3, `kdb ${i}00b`), { departs });
      const b = await request(db, rider, j, 1);
      await asUser(db, driver, () => db.query(`select public.respond_to_booking($1, true)`, [b]));
      await db.query(`update public.journeys set departs_at = now() - interval '${i} hours', arrives_at = now() - interval '${i} hours' + interval '50 minutes' where id = $1`, [j]);
      await asUser(db, driver, () => db.query(`select public.start_journey($1)`, [j]));
      await asUser(db, driver, () => db.query(`select public.complete_journey($1)`, [j]));
      await asUser(db, rider, () => db.query(`select public.rate_trip($1, $2)`, [b, stars]));
    }
    const shown = await asUser(db, brian, () => one<{ average: string; ratings: number }>(db, `select * from public.user_rating($1)`, [driver]));
    assert.deepEqual(shown, { average: "4.0", ratings: 3 });
  });

  test("ratings close 14 days after the trip", async () => {
    await db.query(`update public.bookings set completed_at = now() - interval '15 days' where id = $1`, [brianBooking]);
    await db.query(`update public.bookings set status = 'completed' where id = $1`, [brianBooking]);
    await assert.rejects(asUser(db, brian, () => db.query(`select public.rate_trip($1, 2)`, [brianBooking])), /14 days/);
  });
});
