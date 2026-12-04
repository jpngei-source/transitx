// On-demand ride helpers shared by the passenger and driver screens.

import type { VehicleClass } from "../i18n/en";

export type RideStatus = "searching" | "accepted" | "arrived" | "in_progress" | "completed" | "cancelled_by_passenger" | "no_driver";
export const ACTIVE_RIDE: RideStatus[] = ["searching", "accepted", "arrived", "in_progress"];

export type Quote = {
  vehicle_class: VehicleClass; fare_minor: number; currency: string; distance_m: number; duration_s: number;
  night: boolean; drivers_nearby: number;
};

export const CLASS_ICONS: Record<VehicleClass, "car-outline" | "bicycle-outline" | "car-sport-outline"> = {
  car: "car-outline",
  motorbike: "bicycle-outline",
  tuktuk: "car-sport-outline",
};

/** Whole minutes, at least one. */
export const minutes = (seconds: number) => Math.max(1, Math.round(seconds / 60));

/** Rough minutes for a driver to reach the pickup through town traffic (about 20 km/h). */
export const etaMinutes = (metres: number) => Math.max(1, Math.round(metres / 1000 / 20 * 60));

/** Seconds left before a search ends, never negative. */
export const secondsLeft = (until: string, now = Date.now()) => Math.max(0, Math.round((Date.parse(until) - now) / 1000));
