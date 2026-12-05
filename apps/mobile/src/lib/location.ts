// The phone's position, asked for only when a screen needs it (finding a ride, going online, SOS).

import * as Location from "expo-location";

export type Point = { lat: number; lng: number };

/** Current position, or null if the person declines or the phone cannot tell. Never throws. */
export async function currentPosition(): Promise<Point | null> {
  try {
    const { status } = await Location.requestForegroundPermissionsAsync();
    if (status !== "granted") return null;
    const last = await Location.getLastKnownPositionAsync({ maxAge: 60_000, requiredAccuracy: 200 });
    const p = last ?? (await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }));
    return { lat: p.coords.latitude, lng: p.coords.longitude };
  } catch {
    return null;
  }
}

/** Calls back with the position every so often while a screen is open; returns a stop function. */
export async function watchPosition(onMove: (p: Point) => void, everyMs = 20_000, everyMetres = 50): Promise<() => void> {
  try {
    const { status } = await Location.getForegroundPermissionsAsync();
    if (status !== "granted") return () => undefined;
    const sub = await Location.watchPositionAsync(
      { accuracy: Location.Accuracy.Balanced, timeInterval: everyMs, distanceInterval: everyMetres },
      (p) => onMove({ lat: p.coords.latitude, lng: p.coords.longitude }),
    );
    return () => sub.remove();
  } catch {
    return () => undefined;
  }
}
