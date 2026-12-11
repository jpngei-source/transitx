// Cargo: types and pure helpers shared by the cargo owner's and the transporter's screens.

import type { CargoType } from "../i18n/en";
import type { TimeSlot } from "./rides";

export const CARGO_TYPES: CargoType[] = [
  "general", "building_materials", "farm_produce", "household", "fragile", "perishable", "machinery", "livestock", "other",
];
/** Vehicle categories that only carry goods. */
export const GOODS_VEHICLES = ["light_truck", "lorry", "trailer"] as const;
/** Categories that can carry goods and so ask for a capacity. */
export const CAPACITY_VEHICLES = ["van", "pickup", ...GOODS_VEHICLES] as const;

export type CargoRequestRow = {
  request_id: string; status: "open" | "agreed" | "cancelled" | "expired"; cargo_type: CargoType; description: string;
  weight_kg: number; length_cm: number | null; width_cm: number | null; height_cm: number | null; needs_loading: boolean;
  pickup_name: string; pickup_note: string | null; dropoff_name: string; distance_m: number; ready_at: string;
  currency: string; expires_at: string; job_id: string | null;
  quote_id: string | null; quote_status: "open" | "agreed" | null; amount_minor: number | null;
  last_offer_by: "provider" | "owner" | null; my_offers_left: number | null;
  provider_name: string | null; provider_badge: string | null; provider_rating: string | null; provider_ratings: number | null;
  vehicle: string | null; vehicle_category: string | null; capacity_kg: number | null;
  per_km_minor: number | null; per_tonne_minor: number | null; suggested_minor: number | null; special_note: string | null;
  on_the_way: boolean | null; unread_messages: number;
};

export type MyCargoRequest = {
  request_id: string; status: CargoRequestRow["status"]; cargo_type: CargoType; description: string; weight_kg: number;
  pickup_name: string; dropoff_name: string; ready_at: string; expires_at: string; quotes: number; lowest_minor: number | null;
  job_id: string | null; job_status: CargoJobStatus | null; agreed_minor: number | null; currency: string; created_at: string;
};

export type CargoJobStatus = "agreed" | "collected" | "delivered" | "cancelled_by_owner" | "cancelled_by_provider";

export type CargoJob = {
  job_id: string; status: CargoJobStatus; my_role: "owner" | "provider"; agreed_minor: number; currency: string;
  cargo_type: CargoType; description: string; weight_kg: number; needs_loading: boolean; riders: number;
  pickup_name: string; pickup_note: string | null; dropoff_name: string; distance_m: number; ready_at: string;
  agreed_at: string; collected_at: string | null; delivered_at: string | null; cancelled_at: string | null; cancel_reason: string | null;
  owner_name: string; owner_phone: string | null; provider_name: string; provider_phone: string | null;
  vehicle: string; plate: string; capacity_kg: number | null; quote_id: string; can_rate: boolean;
};

export type MyCargoJob = {
  job_id: string; status: CargoJobStatus; my_role: "owner" | "provider"; agreed_minor: number; currency: string;
  pickup_name: string; dropoff_name: string; weight_kg: number; ready_at: string; other_name: string; agreed_at: string;
};

export type Suggested = { distance_minor: number; weight_minor: number; loading_minor: number; minimum_minor: number; total_minor: number };

export type OpenCargoRequest = {
  request_id: string; cargo_type: CargoType; description: string; weight_kg: number;
  length_cm: number | null; width_cm: number | null; height_cm: number | null; needs_loading: boolean; riders: number;
  pickup_name: string; pickup_note: string | null; dropoff_name: string; distance_m: number; ready_at: string; currency: string;
  pickup_distance_m: number; owner_name: string; owner_rating: string | null; owner_ratings: number; expires_at: string;
  suggested: Suggested; vehicle_id: string; on_the_way: boolean;
  my_quote_id: string | null; amount_minor: number | null; last_offer_by: "provider" | "owner" | null;
  fee_minor: number; owner_fee_ready: boolean;
};

/** Time left on a 24-hour request: "23 h 05 min", or "12 min" in the last hour, never below zero. */
export function hoursLeft(until: string, now = Date.now()): string {
  const m = Math.max(0, Math.floor((Date.parse(until) - now) / 60000));
  return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min` : `${m} min`;
}

const READY_TIME: Record<Exclude<TimeSlot, "now">, string> = { any: "08:00", morning: "08:00", afternoon: "13:00", evening: "17:00" };

/**
 * When the cargo is ready, from the same quick choices as a shared ride: right now; later today (three hours
 * from now, so it isn't treated as a roadside load); or the start of a part of a later day, in Nairobi time.
 */
export function cargoReadyAt(day: string, slot: TimeSlot, now = new Date()): Date {
  if (slot === "now") return now;
  if (slot === "any" && day === nairobiDay(0, now)) return new Date(now.getTime() + 3 * 3_600_000);
  const at = new Date(`${day}T${READY_TIME[slot]}:00+03:00`);
  return at.getTime() < now.getTime() ? now : at;
}

/** Ready within two hours: the server treats it as a load waiting at the roadside. */
export function isNeededNow(readyAtIso: string, now = Date.now()): boolean {
  return Date.parse(readyAtIso) <= now + 2 * 3_600_000;
}

/** A weight typed in kg, or null if it isn't between 1 and 60,000. */
export function parseKg(text: string, max = 60000): number | null {
  const clean = text.replace(/[,\s]/g, "").replace(/kg$/i, "");
  if (!/^\d{1,5}$/.test(clean)) return null;
  const n = Number(clean);
  return n >= 1 && n <= max ? n : null;
}

/** An optional size in cm: empty is fine (null), otherwise 1 to the limit. Undefined means invalid. */
export function parseCm(text: string, max: number): number | null | undefined {
  if (!text.trim()) return null;
  const clean = text.replace(/[,\s]/g, "");
  if (!/^\d{1,4}$/.test(clean)) return undefined;
  const n = Number(clean);
  return n >= 1 && n <= max ? n : undefined;
}

/** Nairobi calendar day (YYYY-MM-DD) a number of days ahead, for return trips. */
export function nairobiDay(daysAhead: number, now = new Date()): string {
  const local = new Date(now.getTime() + 3 * 3_600_000);
  local.setUTCDate(local.getUTCDate() + daysAhead);
  return local.toISOString().slice(0, 10);
}
