// Pure helpers for ride sharing screens. Kept free of React and Supabase so they can be tested.

export type LatLng = { lat: number; lng: number };
export type Place = { id: string; name: string; region: string; kind: "town" | "area" | "landmark" | "village"; lat: number; lng: number };

/**
 * A place carried from one screen to the next. The whole place travels, not just its id, because a
 * small town found by searching is not in the phone's list of main towns.
 */
export function placeParam(p: Place): string {
  return JSON.stringify({ id: p.id, name: p.name, region: p.region, kind: p.kind, lat: p.lat, lng: p.lng });
}

/** Reads a place passed by placeParam(), or (for older links) looks an id up in the phone's list. */
export function placeFromParam(value: string | undefined, places: Place[] | null | undefined): Place | null {
  if (!value) return null;
  if (value.startsWith("{")) {
    try {
      const p = JSON.parse(value) as Partial<Place>;
      if (typeof p.id === "string" && typeof p.name === "string" && Number.isFinite(p.lat) && Number.isFinite(p.lng)) {
        return { id: p.id, name: p.name, region: p.region ?? "", kind: p.kind ?? "town", lat: p.lat!, lng: p.lng! };
      }
    } catch {
      return null;
    }
    return null;
  }
  return places?.find((p) => p.id === value) ?? null;
}

/** Kenya keeps East Africa Time (UTC+3) all year, with no daylight saving. */
export const EAT_OFFSET = "+03:00";
const EAT_MS = 3 * 3_600_000;

/** Amount in minor units (cents) shown as "KES 1,250", or "KES 1,250.50" when there are cents. */
export function formatMoney(minor: number, currency = "KES"): string {
  const whole = Math.trunc(minor / 100);
  const cents = Math.abs(minor % 100);
  const grouped = Math.abs(whole).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const sign = minor < 0 ? "-" : "";
  return `${currency} ${sign}${grouped}${cents ? `.${cents.toString().padStart(2, "0")}` : ""}`;
}

/** "250", "1,250" or "KES 250.50" typed by a person, as minor units. Null if it is not an amount. */
export function parseMoney(text: string): number | null {
  const clean = text.replace(/kes|ksh|sh/gi, "").replace(/[\s,]/g, "");
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(clean)) return null;
  const [whole, frac = ""] = clean.split(".");
  return Number(whole) * 100 + Number(frac.padEnd(2, "0"));
}

/** "7:30", "07:30", "0730" or "730" as "07:30". Null if it is not a time of day. */
export function parseTime(text: string): string | null {
  const m = text.trim().match(/^(\d{1,2})[:.h]?(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return `${h.toString().padStart(2, "0")}:${m[2]}`;
}

/** A day (YYYY-MM-DD) and time (HH:MM) in Kenya as an exact instant. */
export function kenyaDateTime(day: string, time: string): Date {
  return new Date(`${day}T${time}:00${EAT_OFFSET}`);
}

/** The calendar day in Kenya for an instant, as YYYY-MM-DD. */
export function kenyaDay(at: Date): string {
  return new Date(at.getTime() + EAT_MS).toISOString().slice(0, 10);
}

/** The next n days in Kenya, starting today. */
export function upcomingDays(now: Date, n: number): string[] {
  const start = new Date(`${kenyaDay(now)}T12:00:00Z`).getTime();
  return Array.from({ length: n }, (_, i) => new Date(start + i * 86_400_000).toISOString().slice(0, 10));
}

const WEEKDAYS = { en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], sw: ["Jpi", "Jtt", "Jnn", "Jtn", "Alh", "Ijm", "Jmo"] };
const MONTHS = {
  en: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
  sw: ["Jan", "Feb", "Mac", "Apr", "Mei", "Jun", "Jul", "Ago", "Sep", "Okt", "Nov", "Des"],
};

/** "Tue 8 Dec" for a YYYY-MM-DD day. */
export function dayLabel(day: string, lang: "en" | "sw" = "en"): string {
  const d = new Date(`${day}T12:00:00Z`);
  return `${WEEKDAYS[lang][d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[lang][d.getUTCMonth()]}`;
}

/** "Tue 8 Dec, 07:30" for an instant, in Kenya time. */
export function formatKenyaDateTime(iso: string | Date, lang: "en" | "sw" = "en"): string {
  const at = typeof iso === "string" ? new Date(iso) : iso;
  const local = new Date(at.getTime() + EAT_MS);
  const hh = local.getUTCHours().toString().padStart(2, "0");
  const mm = local.getUTCMinutes().toString().padStart(2, "0");
  return `${dayLabel(kenyaDay(at), lang)}, ${hh}:${mm}`;
}

/** Straight-line distance in metres (haversine). */
export function distanceM(a: LatLng, b: LatLng): number {
  const R = 6_371_008.8;
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Length of a route through the given points, in metres. */
export function routeLengthM(points: LatLng[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += distanceM(points[i - 1], points[i]);
  return total;
}

/** The route as the database expects it: [longitude, latitude] pairs, start to end. */
export function routeCoordinates(points: LatLng[]): [number, number][] {
  return points.map((p) => [Number(p.lng.toFixed(6)), Number(p.lat.toFixed(6))]);
}

/** Plates are stored without spaces in capitals: "kda 123a" becomes "KDA123A". */
export function normalisePlate(text: string): string {
  return text.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

const CAR_PLATE = /^K[A-Z]{2}\d{3}[A-Z]?$/;
/** Motorbikes and three-wheelers carry a four-letter prefix: KMFA 123B. */
const BIKE_PLATE = /^K[A-Z]{3}\d{3}[A-Z]$/;

/** Kenyan plates: cars KDA 123A (or the older KBZ 456), motorbikes and tuk-tuks KMFA 123B. */
export function isKenyanPlate(text: string): boolean {
  const p = normalisePlate(text);
  return CAR_PLATE.test(p) || BIKE_PLATE.test(p);
}

/** "KDA 123A" for display. */
export function displayPlate(plate: string): string {
  const p = normalisePlate(plate);
  if (CAR_PLATE.test(p)) return `${p.slice(0, 3)} ${p.slice(3)}`;
  return BIKE_PLATE.test(p) ? `${p.slice(0, 4)} ${p.slice(4)}` : p;
}

/** Case- and accent-insensitive place search; prefix matches first, then by popularity order given. */
export function filterPlaces<T extends { name: string; region: string }>(places: T[], query: string, limit = 8): T[] {
  const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const q = norm(query.trim());
  if (!q) return places.slice(0, limit);
  const starts: T[] = [];
  const contains: T[] = [];
  for (const p of places) {
    const n = norm(p.name);
    if (n.startsWith(q) || n.split(/[\s(]+/).some((w) => w.startsWith(q))) starts.push(p);
    else if (n.includes(q) || norm(p.region).startsWith(q)) contains.push(p);
  }
  return [...starts, ...contains].slice(0, limit);
}

/** Hand-picked matches first, then server matches not already shown, up to limit. */
export function mergePlaces<T extends { id: string; name: string; region: string }>(local: T[], remote: T[], limit: number): T[] {
  const seen = new Set(local.map((p) => `${p.name.toLowerCase()}|${p.region.toLowerCase()}`));
  const ids = new Set(local.map((p) => p.id));
  const extra = remote.filter((p) => !ids.has(p.id) && !seen.has(`${p.name.toLowerCase()}|${p.region.toLowerCase()}`));
  return [...local, ...extra].slice(0, limit);
}

/** A key that makes a request safe to retry: the same key never books twice. */
export function newRequestKey(random: () => number = Math.random): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  let s = "";
  for (let i = 0; i < 24; i++) s += chars[Math.floor(random() * chars.length)];
  return `req-${s}`;
}

/** "now" is for someone already at the roadside: cars passing from a little while ago to three hours ahead. */
export type TimeSlot = "now" | "any" | "morning" | "afternoon" | "evening";
const SLOT_HOURS: Record<Exclude<TimeSlot, "now">, [string, string]> = {
  any: ["00:00", "23:59"],
  morning: ["05:00", "12:00"],
  afternoon: ["12:00", "17:00"],
  evening: ["17:00", "23:59"],
};

/** The search window for a day and part of the day, in Kenya time. Null when it is already over. */
export function searchWindow(day: string, slot: TimeSlot, now: Date = new Date()): { earliest: Date; latest: Date } | null {
  // A driver's passing time is an estimate, so include cars due up to 20 minutes ago.
  if (slot === "now") return { earliest: new Date(now.getTime() - 20 * 60_000), latest: new Date(now.getTime() + 3 * 3_600_000) };
  const [from, to] = SLOT_HOURS[slot];
  const latest = kenyaDateTime(day, to);
  if (latest.getTime() <= now.getTime()) return null;
  const start = kenyaDateTime(day, from);
  return { earliest: start.getTime() < now.getTime() ? now : start, latest };
}

export type SortKey = "best" | "cheapest" | "earliest";
type Sortable = { score: number | string; price_per_seat_minor: number; pickup_eta: string };

/** Results arrive best match first; people can re-sort by price or time. */
export function sortMatches<T extends Sortable>(rows: T[], key: SortKey): T[] {
  const copy = [...rows];
  if (key === "cheapest") copy.sort((a, b) => a.price_per_seat_minor - b.price_per_seat_minor || Number(b.score) - Number(a.score));
  else if (key === "earliest") copy.sort((a, b) => Date.parse(a.pickup_eta) - Date.parse(b.pickup_eta));
  else copy.sort((a, b) => Number(b.score) - Number(a.score));
  return copy;
}

/** "350 m" or "2.4 km". */
export function formatDistance(m: number): string {
  return m < 1000 ? `${Math.max(50, Math.round(m / 50) * 50)} m` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;
}

/** A place for a dropped pin: the name the person typed, else the street, else "Pinned location". */
export function pinnedPlace(p: { lat: number; lng: number }, typed: string, address: { name: string | null; area: string | null }, fallback: string): Place {
  const name = (typed.trim() || address.name || fallback).slice(0, 100);
  const region = address.area ?? `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`;
  return { id: `pin-${p.lat.toFixed(5)},${p.lng.toFixed(5)}`, name, region, kind: "landmark", lat: p.lat, lng: p.lng };
}
