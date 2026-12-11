// Road help: everything a traveller may need on the road. Breakdown help (mechanics, towing, tyres,
// batteries, spare parts, fuel), health and safety (hospitals, ambulances, chemists, police) and places to
// stop (lodgings, hotels, food, rest stops, cash, shops, car wash, secure parking). Pure helpers shared by the finder and the business screens (tested in tests/road-help-app.test.ts).

export type RoadHelpCategory =
  | "mechanic" | "towing" | "tyre_repair" | "auto_electrician" | "spare_parts" | "fuel" | "car_wash" | "parking"
  | "hospital" | "ambulance" | "pharmacy" | "police"
  | "lodging" | "hotel" | "restaurant" | "rest_stop"
  | "money" | "shop";

/** Every kind of place a business can list as, in the order the finder shows them (same list as the database). */
export const ROAD_HELP_CATEGORIES: RoadHelpCategory[] = [
  "fuel", "mechanic", "towing", "tyre_repair", "auto_electrician", "spare_parts",
  "hospital", "ambulance", "pharmacy", "police",
  "lodging", "hotel", "restaurant", "rest_stop",
  "money", "shop", "car_wash", "parking",
];

/** Kinds you can "Ask for help" with: urgent vehicle or medical help. Hotels and shops you just call. */
export const ROAD_HELP_REQUEST_CATEGORIES: RoadHelpCategory[] = [
  "mechanic", "towing", "tyre_repair", "auto_electrician", "spare_parts", "fuel", "hospital", "ambulance",
];

/** Ionicons names for each kind of help. */
export const ROAD_HELP_ICONS: Record<RoadHelpCategory, string> = {
  mechanic: "construct", spare_parts: "cog", towing: "car", tyre_repair: "disc", fuel: "flame", hospital: "medkit", ambulance: "pulse",
  auto_electrician: "battery-charging", car_wash: "water", parking: "lock-closed", pharmacy: "bandage", police: "shield",
  lodging: "bed", hotel: "business", restaurant: "restaurant", rest_stop: "cafe", money: "cash", shop: "cart",
};

export type RoadHelpListing = {
  listing_id: string; category: RoadHelpCategory; name: string; location_name: string; lat: number; lng: number;
  distance_m: number; notes: string | null; hours: string | null; online: boolean;
  live_lat: number | null; live_lng: number | null; seen_seconds: number | null;
  phone: string | null; phone2: string | null; mine: boolean;
};

export type MyRoadHelpListing = {
  listing_id: string; category: RoadHelpCategory; name: string; phone: string; phone2: string | null; location_name: string;
  lat: number; lng: number; notes: string | null; hours: string | null; paid_until: string | null; online: boolean; hidden_by_admin: boolean;
};

/** The person in trouble's latest request, one row per offer (see my_road_help_request). */
export type MyRoadHelpRequestRow = {
  request_id: string; category: RoadHelpCategory; note: string | null; location_name: string | null; status: "open" | "matched";
  created_at: string; expires_at: string; offer_id: string | null; offer_status: "offered" | "accepted" | null;
  listing_name: string | null; listing_category: RoadHelpCategory | null; distance_m: number | null; online: boolean | null;
  paid_listing: boolean | null; phone: string | null; phone2: string | null; lat: number | null; lng: number | null;
};

/** A request a business can answer (see road_help_requests_near). */
export type RoadHelpRequestSeen = {
  request_id: string; category: RoadHelpCategory; note: string | null; location_name: string | null; lat: number; lng: number;
  distance_m: number; created_at: string; expires_at: string; requester_name: string; listing_id: string; listing_name: string;
  match_fee_minor: number; my_offer: "offered" | "accepted" | "not_chosen" | "withdrawn" | null; requester_phone: string | null;
};

/**
 * Public emergency numbers, always free to call. 999 and 112 reach Kenya's emergency services;
 * 1199 is the Kenya Red Cross toll-free line (ambulance and emergency help).
 */
export const EMERGENCY_NUMBERS = [
  { key: "police", number: "999" },
  { key: "emergency", number: "112" },
  { key: "redCross", number: "1199" },
] as const;

/** A stored number (2547XXXXXXXX) as people write it: 0712 345 678. */
export function displayPhone(stored: string): string {
  const d = stored.replace(/\D/g, "");
  const local = d.startsWith("254") ? `0${d.slice(3)}` : d;
  return local.length === 10 ? `${local.slice(0, 4)} ${local.slice(4, 7)} ${local.slice(7)}` : local;
}

/** A Kenyan mobile number typed any usual way, or null if it isn't one. Mirrors the server's check. */
export function normaliseKenyanMobile(text: string): string | null {
  const d = text.replace(/\D/g, "");
  if (/^0[17]\d{8}$/.test(d)) return `254${d.slice(1)}`;
  if (/^[17]\d{8}$/.test(d)) return `254${d}`;
  if (/^254[17]\d{8}$/.test(d)) return d;
  return null;
}

/** Whole days left on a paid listing (0 once it has run out), or null if never paid. */
export function daysLeft(paidUntil: string | null, now = Date.now()): number | null {
  if (!paidUntil) return null;
  return Math.max(0, Math.ceil((Date.parse(paidUntil) - now) / 86_400_000));
}

/** Hours and minutes until contacts close again, e.g. "23 h 10 min". */
export function openFor(until: string, now = Date.now()): string {
  const m = Math.max(0, Math.floor((Date.parse(until) - now) / 60000));
  return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min` : `${m} min`;
}
