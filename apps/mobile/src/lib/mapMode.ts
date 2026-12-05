import { useEffect, useState } from "react";
import { Platform } from "react-native";

export type MapMode = "standard" | "satellite" | "terrain" | "hybrid";

// Google Maps (Android) has a terrain view. Apple Maps (iPhone) does not, so iPhones get satellite
// with road names instead.
export const MAP_MODES: MapMode[] = Platform.OS === "ios" ? ["standard", "satellite", "hybrid"] : ["standard", "satellite", "terrain"];

// The chosen style is kept while the app is open, so every map opens the way the person left the last one.
let current: MapMode = "standard";
const listeners = new Set<(m: MapMode) => void>();

export function useMapMode(): [MapMode, (m: MapMode) => void] {
  const [mode, setMode] = useState<MapMode>(current);
  useEffect(() => {
    listeners.add(setMode);
    return () => { listeners.delete(setMode); };
  }, []);
  const choose = (m: MapMode) => {
    current = m;
    listeners.forEach((l) => l(m));
  };
  return [mode, choose];
}
