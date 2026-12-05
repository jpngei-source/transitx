// Keeps an online rider reachable while they use other apps or lock the phone: Android runs a small
// "You're online" notification (a foreground service) and Sojona sends the position every 30 seconds,
// which also counts as checking in. Needs the installed app; Expo Go can't run it.
//
// The task must be defined when the JavaScript bundle loads, so app/_layout.tsx imports this file first.

import { Platform } from "react-native";
import * as Location from "expo-location";
import * as TaskManager from "expo-task-manager";
import { supabase } from "./supabase";

export const ONLINE_TASK = "sojona-online-location";

async function onLocations({ data, error }: TaskManager.TaskManagerTaskBody<{ locations?: Location.LocationObject[] }>) {
  if (error || !supabase) return;
  const p = data?.locations?.[data.locations.length - 1];
  if (p) {
    await supabase.rpc("update_driver_location", { p_lat: p.coords.latitude, p_lng: p.coords.longitude, p_location_name: null });
  }
  // Went offline elsewhere or the 12 hours are up: stop the service.
  const { data: still } = await supabase.rpc("driver_still_here");
  if (still === false) await stopOnlineInBackground();
}

try {
  if (Platform.OS !== "web") TaskManager.defineTask(ONLINE_TASK, onLocations);
} catch {
  // Expo Go on Android has no background tasks; the app works without them.
}

export async function backgroundAvailable(): Promise<boolean> {
  if (Platform.OS === "web") return false;
  try {
    return await TaskManager.isAvailableAsync();
  } catch {
    return false;
  }
}

export async function backgroundPermission(): Promise<"granted" | "denied" | "undetermined"> {
  try {
    return (await Location.getBackgroundPermissionsAsync()).status as "granted" | "denied" | "undetermined";
  } catch {
    return "denied";
  }
}

/** Foreground first, then "Allow all the time" (Android opens its settings page for that). */
export async function askBackgroundPermission(): Promise<boolean> {
  try {
    const fg = await Location.requestForegroundPermissionsAsync();
    if (fg.status !== "granted") return false;
    return (await Location.requestBackgroundPermissionsAsync()).status === "granted";
  } catch {
    return false;
  }
}

export async function startOnlineInBackground(title: string, body: string): Promise<boolean> {
  try {
    if (!(await backgroundAvailable()) || (await backgroundPermission()) !== "granted") return false;
    if (await Location.hasStartedLocationUpdatesAsync(ONLINE_TASK)) return true;
    await Location.startLocationUpdatesAsync(ONLINE_TASK, {
      accuracy: Location.Accuracy.Balanced,
      timeInterval: 30_000,
      distanceInterval: 0,
      pausesUpdatesAutomatically: false,
      showsBackgroundLocationIndicator: true,
      foregroundService: { notificationTitle: title, notificationBody: body, notificationColor: "#0B5FFF", killServiceOnDestroy: false },
    });
    return true;
  } catch {
    return false;
  }
}

export async function stopOnlineInBackground() {
  try {
    if (await Location.hasStartedLocationUpdatesAsync(ONLINE_TASK)) await Location.stopLocationUpdatesAsync(ONLINE_TASK);
  } catch {
    // Not running.
  }
}
