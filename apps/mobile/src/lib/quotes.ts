// Get quotes: types and helpers shared by the passenger's and the driver's screens.

import type { VehicleClass } from "../i18n/en";

export type QuoteRow = {
  request_id: string; status: "open" | "agreed" | "cancelled" | "expired"; vehicle_class: VehicleClass;
  pickup_name: string; dropoff_name: string; distance_m: number; duration_s: number; guide_fare_minor: number;
  currency: string; expires_at: string; ride_id: string | null;
  quote_id: string | null; quote_status: "open" | "agreed" | null; amount_minor: number | null;
  last_offer_by: "driver" | "passenger" | null; my_offers_left: number | null; driver_name: string | null;
  driver_badge: string | null; driver_rating: string | null; driver_ratings: number | null; vehicle: string | null;
  driver_distance_m: number | null; special_note: string | null; unread_messages: number;
};

export type OpenQuoteRequest = {
  request_id: string; vehicle_class: VehicleClass; pickup_name: string; pickup_note: string | null; dropoff_name: string;
  distance_m: number; duration_s: number; night: boolean; guide_fare_minor: number; suggested_minor: number; currency: string;
  pickup_distance_m: number; passenger_name: string; passenger_rating: string | null; passenger_ratings: number;
  expires_at: string; my_quote_id: string | null; my_quote_status: string | null; amount_minor: number | null;
  last_offer_by: "driver" | "passenger" | null; fee_minor: number; passenger_fee_ready: boolean;
};

/** Whole shillings typed by a person, as cents, or null if it isn't a sensible price. */
export function priceToMinor(text: string): number | null {
  const clean = text.replace(/[,\s]/g, "").replace(/^(KES|KSh)/i, "");
  if (!/^\d{2,6}$/.test(clean)) return null;
  const n = Number(clean);
  return n >= 10 ? n * 100 : null;
}

/** Minutes and seconds left, e.g. "7:05". */
export function countdown(until: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((Date.parse(until) - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
