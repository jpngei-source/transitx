import { describe, test, before } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { asUser, createAuthUser, freshDb, makeOwner } from "./helpers/db.ts";
import { approve, one, rows } from "./helpers/rides.ts";

const INDUSTRIAL_AREA = { name: "Industrial Area", lat: -1.3080, lng: 36.8510 };
const WESTLANDS = { name: "Westlands", lat: -1.2676, lng: 36.8108 };
const NAKURU = { name: "Nakuru", lat: -0.3031, lng: 36.0800 };

// Much cargo travels with its owner: produce to market, materials to a site. The request says how many
// people ride along, and the transporter sees it before quoting.
describe("cargo with its owner riding along", () => {
  let db: PGlite;
  let owner: string, mwangi: string, farmer: string;

  const ask = (who: string, riders?: number) => asUser(db, who, async () => (await one<{ id: string }>(db,
    `select public.request_cargo('farm_produce', '40 sacks of potatoes', 2000, null, null, null, true, $1, $2, $3, null,
                                 $4, $5, $6, now(), $7${riders === undefined ? "" : ", $8"}) id`,
    [WESTLANDS.name, WESTLANDS.lat, WESTLANDS.lng, NAKURU.name, NAKURU.lat, NAKURU.lng, `r-${Math.random()}`,
     ...(riders === undefined ? [] : [riders])])).id);

  before(async () => {
    db = await freshDb();
    owner = await createAuthUser(db, { name: "Owner", email: "owner@example.com" });
    mwangi = await createAuthUser(db, { name: "Mwangi Transporters", phone: "254711000030" });
    farmer = await createAuthUser(db, { name: "Njoroge", phone: "254711000041" });
    await makeOwner(db, owner);
    await approve(db, owner, mwangi, "identity");
    await approve(db, owner, mwangi, "carry_cargo_for_hire");
    await asUser(db, mwangi, () => db.query(`insert into public.vehicles (owner_id, category, make, model, colour, plate, seats, capacity_kg)
      values ($1, 'lorry', 'Isuzu', 'FRR', 'White', 'kcx 101a', 2, 10000)`, [mwangi]));
    await asUser(db, mwangi, () => db.query(`select public.set_cargo_profile($1, $2, $3, 100, 10000, 50000, 300000, 100000, 0, null, true)`,
      [INDUSTRIAL_AREA.name, INDUSTRIAL_AREA.lat, INDUSTRIAL_AREA.lng]));
  });

  test("the transporter sees how many people come with the load", async () => {
    const withTwo = await ask(farmer, 2);
    const justGoods = await ask(farmer);
    const seen = await asUser(db, mwangi, () => rows<{ request_id: string; riders: number }>(db, `select request_id, riders from public.open_cargo_requests()`));
    assert.equal(seen.find((r) => r.request_id === withTwo)?.riders, 2);
    assert.equal(seen.find((r) => r.request_id === justGoods)?.riders, 0, "no riders unless asked");
    const told = await rows<{ riders: number }>(db,
      `select (data->>'riders')::int riders from public.notifications where user_id = $1 and data->>'cargo_request_id' = $2`, [mwangi, withTwo]);
    assert.equal(told[0]?.riders, 2, "the alert says so too");
  });

  test("at most 6 people", async () => {
    await assert.rejects(ask(farmer, 7), /Up to 6 people/);
  });
});
