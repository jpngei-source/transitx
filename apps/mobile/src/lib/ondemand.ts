// On-demand ride helpers shared by the passenger and driver screens.

import type { VehicleClass } from "../i18n/en";

export type RideStatus = "searching" | "accepted" | "arrived" | "in_progress" | "completed" | "cancelled_by_passenger" | "no_driver" | "cancelled_by_driver";
export const ACTIVE_RIDE: RideStatus[] = ["searching", "accepted", "arrived", "in_progress"];

export type Quote = {
  vehicle_class: VehicleClass; fare_minor: number; currency: string; distance_m: number; duration_s: number;
  night: boolean; drivers_nearby: number;
};

/** Whole minutes, at least one. */
export const minutes = (seconds: number) => Math.max(1, Math.round(seconds / 60));

/** Rough minutes for a driver to reach the pickup through town traffic (about 20 km/h). */
export const etaMinutes = (metres: number) => Math.max(1, Math.round(metres / 1000 / 20 * 60));

/** Seconds left before a search ends, never negative. */
export const secondsLeft = (until: string, now = Date.now()) => Math.max(0, Math.round((Date.parse(until) - now) / 1000));

/** A driver on the live map, as the server shares it: no name, plate or phone. */
export type NearDriver = {
  vehicle_class: VehicleClass; lat: number; lng: number; heading_deg: number | null; speed_kmh: number;
  moving: boolean; busy: boolean; seen_s: number; distance_m: number;
};

export type Compass = "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "nw";

/** One of eight compass points for a heading in degrees (0 = north, clockwise). */
export function compass(deg: number): Compass {
  const points: Compass[] = ["n", "ne", "e", "se", "s", "sw", "w", "nw"];
  return points[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
}

/** Counts for the line under the map: how many are free, moving or already carrying someone. */
export function summariseDrivers(drivers: NearDriver[]): { total: number; free: number; moving: number; busy: number } {
  return {
    total: drivers.length,
    free: drivers.filter((d) => !d.busy).length,
    moving: drivers.filter((d) => d.moving).length,
    busy: drivers.filter((d) => d.busy).length,
  };
}
