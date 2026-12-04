// Shared set-up for ride sharing tests: a route along Thika Road, verification, vehicles,
// journeys, searches and seat requests, each run as the right user.

import type { PGlite } from "@electric-sql/pglite";
import { asUser } from "./db.ts";

// A journey from Nairobi CBD to Thika along Thika Road (about 40 km), as [longitude, latitude].
export const THIKA_ROAD = [
  [36.8172, -1.2864], [36.8500, -1.2600], [36.8900, -1.2200], [36.9300, -1.1800],
  [36.9700, -1.1400], [37.0200, -1.0900], [37.0693, -1.0333],
];
export const CBD = { lat: -1.2864, lng: 36.8172 };
export const THIKA = { lat: -1.0333, lng: 37.0693 };
export const ROYSAMBU = { lat: -1.2180, lng: 36.8880 };   // about 0.3 km off the route
export const JUJA = { lat: -1.1000, lng: 37.0130 };       // about 0.3 km off the route
export const KAREN = { lat: -1.3197, lng: 36.7073 };      // far from the route

export const HOUR = 3_600_000;
export const tomorrow = new Date(Date.now() + 24 * HOUR);
export const iso = (d: Date) => d.toISOString();
export const rows = async <T>(db: PGlite, sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
export const one = async <T>(db: PGlite, sql: string, params: unknown[] = []) => (await rows<T>(db, sql, params))[0];

/** Submits every mandatory document for a capability and has the reviewer approve it. */
export async function approve(db: PGlite, reviewer: string, user: string, capability: string, expiresAt: Date | null = null) {
  const sub = await asUser(db, user, async () => {
    const id = (await one<{ id: string }>(db,
      `insert into public.verification_submissions (user_id, country_code, capability) values ($1, 'KE', $2) returning id`,
      [user, capability])).id;
    const types = await rows<{ document_type: string }>(db,
      `select document_type from public.verification_requirements where country_code = 'KE' and capability = $1 and mandatory`,
      [capability]);
    for (const t of types) {
      await db.query(`insert into public.verification_documents (submission_id, document_type, storage_path) values ($1, $2, $3)`,
        [id, t.document_type, `${user}/${id}/${t.document_type}.jpg`]);
    }
    await db.query(`update public.verification_submissions set status = 'pending' where id = $1`, [id]);
    return id;
  });
  await asUser(db, reviewer, () => db.query(`select public.review_submission($1, true, null, $2)`, [sub, expiresAt]));
  return sub;
}

export async function addVehicle(db: PGlite, owner: string, seats = 3, plate = "kda 123a") {
  return asUser(db, owner, async () => (await one<{ id: string }>(db,
    `insert into public.vehicles (owner_id, category, make, model, colour, plate, seats)
     values ($1, 'saloon', 'Toyota', 'Axio', 'Silver', $2, $3) returning id`, [owner, plate, seats])).id);
}

export function publish(db: PGlite, driver: string, vehicle: string, o: { departs?: Date; seats?: number; price?: number; route?: unknown } = {}) {
  return asUser(db, driver, async () => (await one<{ id: string }>(db,
    `select public.publish_journey($1, 'Nairobi CBD', $2, $3, 'Thika', $4, $5, $6, $7, $8, null, $9, 'Leaving from Kencom') id`,
    [vehicle, CBD.lat, CBD.lng, THIKA.lat, THIKA.lng, iso(o.departs ?? tomorrow), o.seats ?? 3, o.price ?? 20000,
     o.route === undefined ? JSON.stringify(THIKA_ROAD) : o.route])).id);
}

export type Match = { journey_id: string; seats_left: number; score: string; score_breakdown: Record<string, number>;
  pickup_distance_m: number; confidence: string; driver_name: string; vehicle: string };

export function search(db: PGlite, user: string, from = ROYSAMBU, to = JUJA, o: { earliest?: Date; latest?: Date; seats?: number } = {}) {
  return asUser(db, user, () => rows<Match>(db,
    `select * from public.search_journeys($1, $2, $3, $4, $5, $6, $7)`,
    [from.lat, from.lng, to.lat, to.lng, iso(o.earliest ?? new Date(tomorrow.getTime() - 2 * HOUR)),
     iso(o.latest ?? new Date(tomorrow.getTime() + 3 * HOUR)), o.seats ?? 1]));
}

export function request(db: PGlite, user: string, journey: string, seats = 1, key = `key-${user}-${journey}`) {
  return asUser(db, user, async () => (await one<{ id: string }>(db,
    `select public.request_seats($1, $2, 'Roysambu footbridge', $3, $4, 'Juja stage', $5, $6, $7, 'I have one small bag') id`,
    [journey, seats, ROYSAMBU.lat, ROYSAMBU.lng, JUJA.lat, JUJA.lng, key])).id);
}

export const seats = (db: PGlite, journey: string) =>
  one<{ seats_held: number; seats_booked: number }>(db, `select seats_held, seats_booked from public.journeys where id = $1`, [journey]);

