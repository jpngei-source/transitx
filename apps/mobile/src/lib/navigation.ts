// Turn-by-turn navigation hands off to Google Maps, which is free and already on most phones.
import { Linking } from "react-native";
import { supabase } from "./supabase";

/** Google Maps directions to a point, starting from wherever the phone is. */
export function directionsUrl(lat: number, lng: number): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;
}

export function openDirections(lat: number, lng: number): void {
  void Linking.openURL(directionsUrl(lat, lng));
}

/**
 * Opens directions to the pickup or drop-off of a shared-ride booking or cargo job. The points come
 * from the server, which gives them only to the people on that trip. Returns an error message, or null.
 */
export async function openTripDirections(kind: "booking" | "cargo_job", id: string, to: "pickup" | "dropoff"): Promise<string | null> {
  if (!supabase) return "Not connected";
  const { data, error } = await supabase.rpc("trip_points", { p_kind: kind, p_id: id });
  if (error) return error.message;
  const p = (data as { pickup_lat: number; pickup_lng: number; dropoff_lat: number; dropoff_lng: number }[] | null)?.[0];
  if (!p) return "Trip not found";
  if (to === "pickup") openDirections(p.pickup_lat, p.pickup_lng);
  else openDirections(p.dropoff_lat, p.dropoff_lng);
  return null;
}
