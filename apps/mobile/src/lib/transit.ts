// Matatu and bus: types and pure helpers shared by the passenger's and the operator's screens.

/** Vehicle categories that run on an operator's routes. */
export const PSV_VEHICLES = ["matatu", "bus"] as const;
export const PSV_MAX_SEATS: Record<string, number> = { matatu: 33, bus: 70 };
export const ROUTE_KINDS = ["matatu", "bus", "shuttle"] as const;
export type RouteKind = (typeof ROUTE_KINDS)[number];

export type Departure = {
  departure_id: string; route_id: string; kind: RouteKind; number: string | null; route_name: string; operator_name: string;
  operator_rating: string | null; operator_ratings: number; from_seq: number; to_seq: number; from_name: string; to_name: string;
  board_at: string; alight_at: string; fare_minor: number; currency: string; seats_left: number; vehicle: string;
  vehicle_category: string; walk_from_m: number; walk_to_m: number; note: string | null; fee_minor: number; operator_fee_ready: boolean;
  /** The operator's own booking site, when they have one and can cover the Sojona fee. */
  booking_url?: string | null;
};

export type TicketStatus = "confirmed" | "boarded" | "no_show" | "cancelled_by_passenger" | "cancelled_by_operator";

export type Ticket = {
  booking_id: string; status: TicketStatus; my_role: "passenger" | "operator"; reference: string; seats: number;
  fare_minor: number; total_minor: number; currency: string; from_name: string; to_name: string; board_at: string;
  route_name: string; route_number: string | null; kind: RouteKind; operator_name: string; operator_phone: string | null;
  crew_phone: string | null; passenger_name: string; passenger_phone: string | null; vehicle: string; vehicle_category: string;
  plate: string; departure_id: string; departure_status: string; departs_at: string; cancel_reason: string | null;
  can_cancel: boolean; fee_minor: number; note: string | null;
};

export type MyTicket = {
  booking_id: string; status: TicketStatus; reference: string; seats: number; total_minor: number; currency: string;
  from_name: string; to_name: string; board_at: string; route_name: string; route_number: string | null; kind: RouteKind;
  operator_name: string; departure_status: string;
};

export type Stop = { seq: number; name: string; minutes: number; fare_minor: number; lat: number; lng: number };
export type MyRoute = {
  route_id: string; kind: RouteKind; number: string | null; name: string; min_fare_minor: number; currency: string;
  active: boolean; stops: Stop[]; upcoming: number; booking_url?: string | null;
};
export type MyDeparture = {
  departure_id: string; route_id: string; route_name: string; route_number: string | null; kind: RouteKind; departs_at: string;
  arrives_at: string; status: "scheduled" | "departed" | "completed" | "cancelled"; seats_offered: number; passengers: number;
  bookings: number; vehicle: string; plate: string;
};
export type ManifestRow = {
  booking_id: string; status: TicketStatus; reference: string; passenger_name: string; passenger_phone: string | null;
  seats: number; from_name: string; to_name: string; board_at: string; total_minor: number;
};

/** The fare between two stages: the difference in fares from the first stage, never below the shortest hop. */
export function stageFare(stops: { fare_minor: number }[], from: number, to: number, minFareMinor: number): number | null {
  if (to <= from || !stops[from] || !stops[to]) return null;
  return Math.max(minFareMinor, stops[to].fare_minor - stops[from].fare_minor);
}

/** A whole number from 0 to max typed by the operator (minutes, shillings), or null. */
export function wholeNumber(text: string, max: number): number | null {
  const clean = text.replace(/[,\s]/g, "");
  if (!/^\d{1,7}$/.test(clean)) return null;
  const n = Number(clean);
  return n <= max ? n : null;
}

/** Checks a route's stages as the database does: first at 0 and 0, then times and fares never going down. */
export function stagesProblem(stages: { minutes: number | null; fare: number | null; named: boolean }[], minFare: number | null): boolean {
  if (stages.length < 2 || minFare === null || minFare < 10) return true;
  if (stages.some((s) => !s.named || s.minutes === null || s.fare === null)) return true;
  if (stages[0].minutes !== 0 || stages[0].fare !== 0) return true;
  for (let i = 1; i < stages.length; i++) {
    if (stages[i].minutes! < stages[i - 1].minutes! || stages[i].fare! < stages[i - 1].fare!) return true;
  }
  const last = stages[stages.length - 1];
  return last.minutes! < 1 || last.fare! < minFare;
}

/** Walking distance to a stage, shown only when it's worth mentioning. */
export function walkText(m: number): string | null {
  if (m < 300) return null;
  return m < 1000 ? `${Math.round(m / 50) * 50} m` : `${(m / 1000).toFixed(1)} km`;
}

/** Hours and minutes of a Kenya-time instant, for "07:30" in result lines. */
export function kenyaTime(iso: string): string {
  const local = new Date(Date.parse(iso) + 3 * 3_600_000);
  return `${String(local.getUTCHours()).padStart(2, "0")}:${String(local.getUTCMinutes()).padStart(2, "0")}`;
}

/** "easycoach.co.ke" from a booking link, so people can see where they are being sent. */
export function siteName(url: string): string {
  const m = /^https:\/\/(?:www\.)?([^/?#]+)/i.exec(url);
  return m ? m[1].toLowerCase() : url;
}
