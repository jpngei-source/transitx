// Home and Work, kept on this phone so the Home screen can offer a one-tap trip to either.

import { useCallback, useEffect, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { placeFromParam, placeParam, type Place } from "./rides";

export type SavedKind = "home" | "work";
export type SavedPlaces = Record<SavedKind, Place | null>;

const KEY = "sojona.savedPlaces.v1";
const EMPTY: SavedPlaces = { home: null, work: null };
const listeners = new Set<(p: SavedPlaces) => void>();

async function read(): Promise<SavedPlaces> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (!raw) return EMPTY;
    const parsed = JSON.parse(raw) as Partial<Record<SavedKind, string>>;
    return { home: placeFromParam(parsed.home, null), work: placeFromParam(parsed.work, null) };
  } catch {
    return EMPTY;
  }
}

export async function savePlace(kind: SavedKind, place: Place | null): Promise<void> {
  const next = { ...(await read()), [kind]: place };
  const stored: Partial<Record<SavedKind, string>> = {};
  for (const k of ["home", "work"] as const) if (next[k]) stored[k] = placeParam(next[k]!);
  try {
    await AsyncStorage.setItem(KEY, JSON.stringify(stored));
  } finally {
    listeners.forEach((l) => l(next));
  }
}

/** The saved Home and Work places; null until they have been read. */
export function useSavedPlaces(): SavedPlaces | null {
  const [places, setPlaces] = useState<SavedPlaces | null>(null);
  const update = useCallback((p: SavedPlaces) => setPlaces(p), []);
  useEffect(() => {
    let live = true;
    void read().then((p) => { if (live) setPlaces(p); });
    listeners.add(update);
    return () => { live = false; listeners.delete(update); };
  }, [update]);
  return places;
}
