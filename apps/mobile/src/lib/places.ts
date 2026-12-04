import { useEffect, useState } from "react";
import { supabase } from "./supabase";
import type { Place } from "./rides";

// The place list is small (under a few hundred rows) and rarely changes, so it is loaded once per
// app session and filtered on the phone.
let cache: Place[] | null = null;
let pending: Promise<Place[]> | null = null;

async function fetchPlaces(): Promise<Place[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from("places")
    .select("id, name, region, kind, lat, lng")
    .eq("country_code", "KE")
    .order("popularity", { ascending: false })
    .order("name");
  if (error) throw error;
  return data as Place[];
}

export function usePlaces(): { places: Place[] | null; failed: boolean; reload: () => void } {
  const [places, setPlaces] = useState<Place[] | null>(cache);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (cache) return;
    let active = true;
    pending ??= fetchPlaces();
    pending
      .then((p) => {
        cache = p;
        if (active) setPlaces(p);
      })
      .catch(() => {
        pending = null;
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [attempt]);

  return { places, failed, reload: () => { setFailed(false); setAttempt((n) => n + 1); } };
}
