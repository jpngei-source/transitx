// What a push notification says, in the person's language. Pure functions, shared by the push-send
// Edge Function and the tests. The full wording stays in the app's Inbox; a push is a short nudge
// that opens the right screen when tapped.

export type Lang = "en" | "sw";
export type PushData = Record<string, unknown> & {
  to?: string; passenger_name?: string; driver_name?: string; sender_name?: string; preview?: string;
  pickup?: string; dropoff?: string; vehicle_class?: string; amount_minor?: number; price_minor?: number;
  name?: string; provider_name?: string; owner_name?: string; category?: string; note?: string; phone?: string | null;
  route?: string; weight_kg?: number; receipt?: string | null; reason?: string | null; negotiated?: boolean;
};
export type Notice = { id: string; kind: string; data: PushData; ride_id?: string | null; booking_id?: string | null; journey_id?: string | null };
export type PushText = { title: string; body: string; channel: "requests" | "default" };

const ksh = (minor?: number) => `KSh ${Math.round((minor ?? 0) / 100).toLocaleString("en-KE")}`;
const s = (v: unknown, fallback = "") => (typeof v === "string" && v.trim() ? v.trim() : fallback);
const phone = (p?: string | null) => (p && p.startsWith("254") ? `0${p.slice(3)}` : "");

const VEHICLE: Record<Lang, Record<string, string>> = {
  en: { motorbike: "boda boda", tuktuk: "tuk-tuk", car: "taxi" },
  sw: { motorbike: "boda boda", tuktuk: "tuk-tuk", car: "teksi" },
};
const HELP: Record<Lang, Record<string, string>> = {
  en: { auto_electrician: "an auto electrician", mechanic: "a mechanic", spare_parts: "spare parts", towing: "towing", tyre_repair: "tyre repair", fuel: "fuel", hospital: "a hospital", ambulance: "an ambulance" },
  sw: { auto_electrician: "fundi umeme wa gari", mechanic: "fundi wa magari", spare_parts: "vipuri", towing: "gari la kuvuta", tyre_repair: "fundi wa tairi", fuel: "mafuta", hospital: "hospitali", ambulance: "ambulensi" },
};

type T = (d: PushData, l: Lang) => [string, string];
const both = (en: (d: PushData) => [string, string], sw: (d: PushData) => [string, string]): T => (d, l) => (l === "sw" ? sw(d) : en(d));
const route = (d: PushData) => `${s(d.pickup)} → ${s(d.dropoff)}`;

// Requests that someone is waiting on ring on the loud "requests" channel.
const URGENT = new Set(["ride_requested", "quote_requested", "cargo_requested", "road_help_requested", "booking_requested",
  "ride_accepted", "ride_arrived", "road_help_matched", "sos_raised"]);

const TEXT: Record<string, T> = {
  ride_requested: both(
    (d) => [`New ${VEHICLE.en[s(d.vehicle_class)] ?? "ride"} request`, `${route(d)}. Open Sojona to accept.`],
    (d) => [`Ombi jipya la ${VEHICLE.sw[s(d.vehicle_class)] ?? "safari"}`, `${route(d)}. Fungua Sojona ukubali.`]),
  ride_accepted: both(
    (d) => ["Your ride is coming", `${s(d.driver_name, "Your driver")} is on the way to ${s(d.pickup, "you")}.`],
    (d) => ["Dereva anakuja", `${s(d.driver_name, "Dereva")} yuko njiani kuja ${s(d.pickup)}.`]),
  ride_arrived: both(
    (d) => ["Your driver has arrived", `${s(d.driver_name, "Your driver")} is at ${s(d.pickup, "the pickup")}.`],
    (d) => ["Dereva amefika", `${s(d.driver_name, "Dereva")} amefika ${s(d.pickup)}.`]),
  ride_driver_cancelled: both(
    (d) => ["Driver cancelled", d.negotiated ? `${s(d.driver_name, "The driver")} cancelled. Your fee is back; ask for quotes again.` : "We're finding you another driver."],
    (d) => ["Dereva ameghairi", d.negotiated ? `${s(d.driver_name, "Dereva")} ameghairi. Ada yako imerudishwa; omba bei tena.` : "Tunakutafutia dereva mwingine."]),
  ride_cancelled_by_passenger: both(
    (d) => ["Ride cancelled", `${s(d.passenger_name, "The passenger")} cancelled the ride from ${s(d.pickup)}.`],
    (d) => ["Safari imeghairiwa", `${s(d.passenger_name, "Abiria")} ameghairi safari kutoka ${s(d.pickup)}.`]),
  quote_requested: both(
    (d) => ["A passenger wants your price", `${route(d)}. Send yours.`],
    (d) => ["Abiria anataka bei yako", `${route(d)}. Tuma bei yako.`]),
  quote_received: both(
    (d) => ["New price", `${s(d.driver_name, "A driver")} can take you for ${ksh(d.amount_minor)}.`],
    (d) => ["Bei mpya", `${s(d.driver_name, "Dereva")} anaweza kukupeleka kwa ${ksh(d.amount_minor)}.`]),
  quote_countered: both(
    (d) => ["New offer", d.to === "driver" ? `${s(d.passenger_name, "The passenger")} offered ${ksh(d.amount_minor)}.` : `${s(d.driver_name, "The driver")} answered with ${ksh(d.amount_minor)}.`],
    (d) => ["Ofa mpya", d.to === "driver" ? `${s(d.passenger_name, "Abiria")} ametoa ${ksh(d.amount_minor)}.` : `${s(d.driver_name, "Dereva")} amejibu ${ksh(d.amount_minor)}.`]),
  quote_agreed: both(
    (d) => ["Price agreed", d.to === "driver" ? `${s(d.passenger_name, "The passenger")} accepted ${ksh(d.amount_minor)}. Go to ${s(d.pickup)}.` : `${s(d.driver_name, "The driver")} accepted and is coming.`],
    (d) => ["Bei imekubaliwa", d.to === "driver" ? `${s(d.passenger_name, "Abiria")} amekubali ${ksh(d.amount_minor)}. Nenda ${s(d.pickup)}.` : `${s(d.driver_name, "Dereva")} amekubali na anakuja.`]),
  booking_requested: both(
    (d) => ["Seat request", `${s(d.passenger_name, "Someone")} wants a seat: ${route(d)}.`],
    (d) => ["Ombi la kiti", `${s(d.passenger_name, "Mtu")} anataka kiti: ${route(d)}.`]),
  booking_confirmed: both(
    (d) => ["Seat confirmed", `${s(d.driver_name, "The driver")} confirmed your seat to ${s(d.dropoff)}.`],
    (d) => ["Kiti kimethibitishwa", `${s(d.driver_name, "Dereva")} amethibitisha kiti chako hadi ${s(d.dropoff)}.`]),
  booking_declined: both(
    (d) => ["Seat not available", `${s(d.driver_name, "The driver")} can't take you to ${s(d.dropoff)} this time.`],
    (d) => ["Kiti hakipatikani", `${s(d.driver_name, "Dereva")} hawezi kukupeleka ${s(d.dropoff)} safari hii.`]),
  booking_cancelled_by_passenger: both(
    (d) => ["Booking cancelled", `${s(d.passenger_name, "A passenger")} cancelled their booking.`],
    (d) => ["Nafasi imeghairiwa", `${s(d.passenger_name, "Abiria")} ameghairi nafasi yake.`]),
  booking_cancelled_by_driver: both(
    (d) => ["Ride cancelled", `${s(d.driver_name, "The driver")} cancelled the ride to ${s(d.dropoff)}.`],
    (d) => ["Safari imeghairiwa", `${s(d.driver_name, "Dereva")} ameghairi safari ya ${s(d.dropoff)}.`]),
  seat_price_offered: both(
    (d) => ["Seat price", d.to === "driver" ? `${s(d.passenger_name, "A passenger")} offered ${ksh(d.price_minor)} a seat.` : `${s(d.driver_name, "The driver")} asks ${ksh(d.price_minor)} a seat.`],
    (d) => ["Bei ya kiti", d.to === "driver" ? `${s(d.passenger_name, "Abiria")} ametoa ${ksh(d.price_minor)} kwa kiti.` : `${s(d.driver_name, "Dereva")} anaomba ${ksh(d.price_minor)} kwa kiti.`]),
  new_message: (d) => [s(d.sender_name, "Sojona"), s(d.preview)],
  quote_message: (d) => [s(d.sender_name, "Sojona"), s(d.preview)],
  cargo_message: (d) => [s(d.sender_name, "Sojona"), s(d.preview)],
  cargo_requested: both(
    (d) => ["New cargo", `${d.weight_kg ? `${Number(d.weight_kg).toLocaleString("en-KE")} kg, ` : ""}${route(d)}. Send a price.`],
    (d) => ["Mzigo mpya", `${d.weight_kg ? `kg ${Number(d.weight_kg).toLocaleString("en-KE")}, ` : ""}${route(d)}. Tuma bei.`]),
  cargo_quote_received: both(
    (d) => ["New cargo price", `${s(d.provider_name, "A transporter")} can carry it for ${ksh(d.amount_minor)}.`],
    (d) => ["Bei mpya ya mzigo", `${s(d.provider_name, "Msafirishaji")} anaweza kuubeba kwa ${ksh(d.amount_minor)}.`]),
  cargo_countered: both(
    (d) => ["New cargo offer", `${s(d.to === "provider" ? d.owner_name : d.provider_name, "They")} offered ${ksh(d.amount_minor)}.`],
    (d) => ["Ofa mpya ya mzigo", `${s(d.to === "provider" ? d.owner_name : d.provider_name, "Wameweka")} ${ksh(d.amount_minor)}.`]),
  cargo_agreed: both(
    (d) => ["Cargo price agreed", d.to === "provider" ? `Collect from ${s(d.pickup)} for ${ksh(d.amount_minor)}.` : `${s(d.provider_name, "The transporter")} accepted ${ksh(d.amount_minor)}.`],
    (d) => ["Bei ya mzigo imekubaliwa", d.to === "provider" ? `Chukua mzigo ${s(d.pickup)} kwa ${ksh(d.amount_minor)}.` : `${s(d.provider_name, "Msafirishaji")} amekubali ${ksh(d.amount_minor)}.`]),
  cargo_cancelled: both(
    () => ["Cargo job cancelled", "Your fee is back in your wallet."],
    () => ["Kazi ya mzigo imeghairiwa", "Ada yako imerudishwa kwenye pochi."]),
  transit_booked: both(
    (d) => ["New booking", `${s(d.passenger_name, "A passenger")} booked on ${s(d.route)}.`],
    (d) => ["Nafasi mpya", `${s(d.passenger_name, "Abiria")} amekata nafasi ${s(d.route)}.`]),
  transit_cancelled: both(
    (d) => ["Trip cancelled", `The operator cancelled your ${s(d.route)} trip. Your fee is back.`],
    (d) => ["Safari imeghairiwa", `Mwendeshaji ameghairi safari yako ya ${s(d.route)}. Ada imerudishwa.`]),
  road_help_requested: both(
    (d) => ["Someone needs help", `${s(d.name, "Someone")} needs ${HELP.en[s(d.category)] ?? "help"}${s(d.note) ? `: “${s(d.note)}”` : "."} Offer to help.`],
    (d) => ["Mtu anahitaji msaada", `${s(d.name, "Mtu")} anahitaji ${HELP.sw[s(d.category)] ?? "msaada"}${s(d.note) ? `: “${s(d.note)}”` : "."} Jitolee kusaidia.`]),
  road_help_offered: both(
    (d) => ["Help is offered", `${s(d.provider_name, "A business")} can help you. Open Road help to choose.`],
    (d) => ["Msaada unapatikana", `${s(d.provider_name, "Biashara")} inaweza kukusaidia. Fungua Msaada barabarani uchague.`]),
  road_help_matched: both(
    (d) => ["You were chosen", `${s(d.name, "The person")} chose you${phone(d.phone) ? `. Call ${phone(d.phone)}` : ""}.`],
    (d) => ["Umechaguliwa", `${s(d.name, "Mtu")} amekuchagua${phone(d.phone) ? `. Piga ${phone(d.phone)}` : ""}.`]),
  sos_raised: both(
    (d) => ["SOS", `${s(d.name, "Someone")} pressed SOS${phone(d.phone) ? ` (${phone(d.phone)})` : ""}. Call them now.`],
    (d) => ["SOS", `${s(d.name, "Mtu")} amebonyeza SOS${phone(d.phone) ? ` (${phone(d.phone)})` : ""}. Mpigie sasa.`]),
  wallet_credited: both(
    (d) => ["Wallet topped up", `${ksh(d.amount_minor)} added${d.receipt ? ` (M-Pesa ${d.receipt})` : ""}.`],
    (d) => ["Pochi imeongezwa", `${ksh(d.amount_minor)} imeongezwa${d.receipt ? ` (M-Pesa ${d.receipt})` : ""}.`]),
  topup_rejected: both(
    (d) => ["Top-up not added", `${ksh(d.amount_minor)}${d.reason ? `: ${s(d.reason)}` : ""}`],
    (d) => ["Pesa haikuongezwa", `${ksh(d.amount_minor)}${d.reason ? `: ${s(d.reason)}` : ""}`]),
};

export function pushText(n: Notice, lang: Lang): PushText | null {
  const t = TEXT[n.kind];
  if (!t) return null;
  const [title, body] = t(n.data ?? {}, lang);
  return { title: title.slice(0, 80), body: body.slice(0, 178), channel: URGENT.has(n.kind) ? "requests" : "default" };
}

/** Expo push messages for one notification, one per phone. */
export function expoMessages(n: Notice, lang: Lang, tokens: string[]) {
  const text = pushText(n, lang);
  if (!text) return [];
  return tokens.map((to) => ({
    to,
    title: text.title,
    body: text.body,
    sound: "default",
    priority: "high",
    channelId: text.channel,
    // The app opens the notification itself (and marks it read) when the push is tapped.
    data: { notification_id: n.id, kind: n.kind },
  }));
}
