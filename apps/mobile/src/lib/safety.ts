// Trip safety helpers: links to a shared trip, and texts opened in the phone's own messaging app.

import type { TripText } from "../i18n/en";

/** Kenya's emergency numbers: 999 (police and emergency) and 112 (emergency, works from any network). */
export const EMERGENCY_NUMBERS = ["999", "112"] as const;

/**
 * The public page for a shared trip, once the TransitX website is hosted (EXPO_PUBLIC_WEB_URL).
 * Until then there is no link, and the text carries the trip details on its own.
 */
export function sharedTripLink(token: string, base = process.env.EXPO_PUBLIC_WEB_URL ?? ""): string | null {
  const root = base.trim().replace(/\/+$/, "");
  if (!/^https:\/\//.test(root) || !/^[0-9a-f]{64}$/.test(token)) return null;
  return `${root}/trip/${token}`;
}

/** A text to several people, opened in the phone's messaging app (iOS and Android differ). */
export function smsUrl(phones: string[], body: string, os: string): string {
  const to = phones.map((p) => `+${p.replace(/^\+/, "")}`).join(",");
  return `sms:${to}${os === "ios" ? "&" : "?"}body=${encodeURIComponent(body)}`;
}

/** The facts a trip text needs, from a journey's details as journey_details returns them. */
export function tripText(
  j: { origin_name: string; destination_name: string; driver_name: string; vehicle: string; plate: string | null },
  when: string,
  link: string | null,
  formatPlate: (plate: string) => string = (p) => p,
): TripText {
  return {
    route: `${j.origin_name} → ${j.destination_name}`,
    when,
    driver: j.driver_name,
    car: j.plate ? `${j.vehicle}, ${formatPlate(j.plate)}` : j.vehicle,
    link,
  };
}
