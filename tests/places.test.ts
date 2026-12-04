import { describe, test, before } from "node:test";
import assert from "node:assert/strict";
import type { PGlite } from "@electric-sql/pglite";
import { freshDb } from "./helpers/db.ts";

type Hit = { name: string; region: string; kind: string; distance_km: number | null };

describe("place search", () => {
  let db: PGlite;
  const search = async (q: string, lat: number | null = null, lng: number | null = null, limit = 8) => {
    await db.exec(`set role anon`);
    try {
      const r = await db.query<Hit>(`select name, region, kind, distance_km from public.search_places($1, $2, $3, $4)`, [q, lat, lng, limit]);
      return r.rows;
    } finally {
      await db.exec(`reset role`);
    }
  };

  before(async () => {
    db = await freshDb();
    // A few places as the GeoNames import adds them. The real GeoNames rows (loaded by migration)
    // are removed first so these tests see only their own villages.
    await db.exec(`
      delete from public.places where geonames_id is not null;
      insert into public.places (country_code, geonames_id, name, region, kind, location, popularity) values
        ('KE', 1, 'Eldama Ravine', 'Baringo', 'town', public.geo_point(0.0518, 35.7197), 5),
        ('KE', 2, 'Kabimoi', 'Baringo', 'village', public.geo_point(0.1100, 35.8000), 1),
        ('KE', 3, 'Kabimoi', 'Baringo', 'village', public.geo_point(0.4000, 35.9000), 1),
        ('KE', 4, 'Timboroa', 'Uasin Gishu', 'village', public.geo_point(0.0700, 35.5400), 1),
        ('KE', 5, 'Ravine Estate', 'Nakuru', 'area', public.geo_point(-0.3000, 36.0700), 1);
    `);
  });

  test("small towns are found by the start of their name, or of any word in it, without signing in", async () => {
    assert.equal((await search("eldama"))[0].name, "Eldama Ravine");
    const ravine = await search("ravine");
    assert.deepEqual(ravine.slice(0, 2).map((h) => h.name).sort(), ["Eldama Ravine", "Ravine Estate"]);
    assert.equal((await search("ELDAMA RAV"))[0].region, "Baringo");
  });

  test("two villages in one county can share a name", async () => {
    assert.equal((await search("kabimoi")).filter((h) => h.name === "Kabimoi").length, 2);
  });

  test("nearer places come first, and with nothing typed the nearest places are listed", async () => {
    const near = await search("kabimoi", 0.12, 35.81);
    assert.ok(near[0].distance_km! < 2, `nearest first: ${JSON.stringify(near)}`);
    const around = await search("", 0.05, 35.72, 3);
    assert.equal(around[0].name, "Eldama Ravine");
    assert.ok(around.every((h) => h.distance_km! <= 60));
    assert.deepEqual(await search(""), [], "nothing typed and no position: nothing to show");
  });

  test("hand-picked places still win their own name, and the limit is capped", async () => {
    const nakuru = await search("nakuru", -0.3, 36.07);
    assert.equal(nakuru[0].name, "Nakuru");
    assert.ok((await search("a", null, null, 500)).length <= 30);
  });
});
