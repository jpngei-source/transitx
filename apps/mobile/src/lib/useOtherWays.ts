import { useEffect, useState } from "react";
import { supabase } from "./supabase";
import { searchWindow, upcomingDays, type Place } from "./rides";
import { services } from "../features";

/** How many trips were found today and the cheapest price, or null while still checking. */
export type Found = { count: number; fromMinor: number | null } | null;

const summary = (prices: number[]): Found => ({ count: prices.length, fromMinor: prices.length ? Math.min(...prices) : null });

/**
 * The other ways to make the same trip today: shared rides going that way, and matatu or bus
 * departures. A failed or switched-off search counts as none found, so nothing waits forever.
 */
export function useOtherWays(from: Place | null, to: Place | null): { shared: Found; transit: Found } {
  const [shared, setShared] = useState<Found>(null);
  const [transit, setTransit] = useState<Found>(null);

  useEffect(() => {
    setShared(null);
    setTransit(null);
    if (!from || !to) return;
    if (!supabase) { setShared(summary([])); setTransit(summary([])); return; }
    const client = supabase;
    let active = true;
    const today = upcomingDays(new Date(), 1)[0];
    const window = searchWindow(today, "any");
    if (services.rideSharing && window) {
      void client.rpc("search_journeys", {
        p_pickup_lat: from.lat, p_pickup_lng: from.lng, p_dropoff_lat: to.lat, p_dropoff_lng: to.lng,
        p_earliest: window.earliest.toISOString(), p_latest: window.latest.toISOString(), p_seats: 1,
      }).then(({ data, error }) => {
        if (active) setShared(summary(error ? [] : (data as { price_per_seat_minor: number }[]).map((r) => Number(r.price_per_seat_minor))));
      }, () => { if (active) setShared(summary([])); });
    } else setShared(summary([]));
    if (services.publicTransport) {
      void client.rpc("search_transit", { p_from_lat: from.lat, p_from_lng: from.lng, p_to_lat: to.lat, p_to_lng: to.lng, p_day: today })
        .then(({ data, error }) => {
          if (active) setTransit(summary(error ? [] : (data as { fare_minor: number }[]).map((r) => Number(r.fare_minor))));
        }, () => { if (active) setTransit(summary([])); });
    } else setTransit(summary([]));
    return () => { active = false; };
  }, [from?.lat, from?.lng, to?.lat, to?.lng]); // eslint-disable-line react-hooks/exhaustive-deps

  return { shared, transit };
}
