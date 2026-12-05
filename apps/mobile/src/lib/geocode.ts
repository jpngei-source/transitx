// Exact places (a building, stage, school or street) found by the phone's own map search, and the
// address under a pin. Uses Google on Android and Apple on iPhone through expo-location, so no extra
// key or account is needed. Never throws: a slow or failed lookup gives no results.

import * as Location from "expo-location";
import type { Place } from "./rides";
import type { Point } from "./location";

// Kenya with a small margin; results outside it are almost always a same-named place abroad.
const inKenya = (p: Point) => p.lat > -5.2 && p.lat < 5.6 && p.lng > 33.4 && p.lng < 42.4;

const within = <T,>(ms: number, work: Promise<T>, fallback: T) =>
  Promise.race([work.catch(() => fallback), new Promise<T>((done) => setTimeout(() => done(fallback), ms))]);

const key = (p: Point) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`;

/** The address at a point, split into a short name ("Moi Avenue") and an area ("Eldoret, Uasin Gishu"). */
export async function addressAt(p: Point): Promise<{ name: string | null; area: string | null }> {
  const list = await within(6000, Location.reverseGeocodeAsync({ latitude: p.lat, longitude: p.lng }), []);
  const a = list[0];
  if (!a) return { name: null, area: null };
  const street = a.street ? [a.street, a.streetNumber].filter(Boolean).join(" ") : null;
  // Google often puts a plus code ("8GXR+2F") in name; that means nothing to a rider.
  const name = a.name && !/^[23456789CFGHJMPQRVWX]{4,}\+/.test(a.name) ? a.name : street;
  const parts = [a.district ?? a.subregion, a.city, a.region].filter((x): x is string => !!x && x !== name);
  const area = [...new Set(parts)].slice(0, 2).join(", ") || null;
  return { name: name ?? null, area };
}

/** Exact places matching what the person typed, up to three, inside Kenya. */
export async function findExactPlaces(query: string): Promise<Place[]> {
  const q = query.trim();
  if (q.length < 3) return [];
  const text = /kenya/i.test(q) ? q : `${q}, Kenya`;
  const hits = await within(6000, Location.geocodeAsync(text), []);
  const points = hits.map((h) => ({ lat: h.latitude, lng: h.longitude })).filter(inKenya)
    .filter((p, i, all) => all.findIndex((o) => key(o) === key(p)) === i).slice(0, 3);
  const name = q.slice(0, 100);
  return Promise.all(points.map(async (p) => {
    const where = await addressAt(p);
    return { id: `addr-${key(p)}`, name, region: where.area ?? where.name ?? "", kind: "landmark" as const, lat: p.lat, lng: p.lng };
  }));
}
