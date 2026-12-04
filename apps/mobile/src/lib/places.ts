import { useEffect, useState } from "react";
import { supabase } from "./supabase";
import type { Place } from "./rides";
export { mergePlaces } from "./rides";
import { currentPosition, type Point } from "./location";

// Two sources of places. The hand-picked list (main towns and Nairobi areas, under a few hundred
// rows) is loaded once per app session and filtered on the phone, so the first suggestions appear
// instantly. Every other town, centre and village in Kenya (several thousand) stays on the server
// and is found with searchPlaces() as the person types, nearest first.
let cache: Place[] | null = null;
let pending: Promise<Place[]> | null = null;

async function fetchPlaces(): Promise<Place[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from("places")
    .select("id, name, region, kind, lat, lng")
    .eq("country_code", "KE")
    .gte("popularity", 10)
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

export type FoundPlace = Place & { distance_km: number | null };

/** Places matching what was typed, nearest first when the position is known; with nothing typed,
 * the places nearest the position. Returns [] when offline or on error: the picker keeps the
 * hand-picked matches it already shows. */
export async function searchPlaces(query: string, near: Point | null, limit = 8): Promise<FoundPlace[]> {
  if (!supabase) return [];
  const { data, error } = await supabase.rpc("search_places", {
    p_query: query, p_lat: near?.lat ?? null, p_lng: near?.lng ?? null, p_limit: limit,
  });
  if (error || !data) return [];
  return data as FoundPlace[];
}

// The position is asked for once, the first time a place picker opens, and reused after that.
let position: Promise<Point | null> | null = null;
export function placePickerPosition(): Promise<Point | null> {
  position ??= currentPosition().then((p) => {
    if (!p) position = null; // ask again next time if the person declined or the phone couldn't tell
    return p;
  });
  return position;
}

