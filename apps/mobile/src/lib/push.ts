// Lock-screen alerts. Works only in the installed Sojona app (a development or store build): Expo Go
// on Android can't receive push notifications, so there this quietly does nothing and riders keep
// the app open as before.

import { Platform } from "react-native";
import Constants, { ExecutionEnvironment } from "expo-constants";
import * as Notifications from "expo-notifications";
import { supabase } from "./supabase";

export const pushSupported =
  Platform.OS !== "web" && Constants.executionEnvironment !== ExecutionEnvironment.StoreClient;

const projectId: string | undefined =
  Constants.expoConfig?.extra?.eas?.projectId ?? (Constants as { easConfig?: { projectId?: string } }).easConfig?.projectId;

if (pushSupported) {
  // Show alerts while the app is open too; the Inbox badge updates on its own.
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldPlaySound: true, shouldSetBadge: false, shouldShowBanner: true, shouldShowList: true }),
  });
}

let myToken: string | null = null;

async function channels() {
  if (Platform.OS !== "android") return;
  // Requests someone is waiting on: loud, like a call. Everything else: a normal alert.
  await Notifications.setNotificationChannelAsync("requests", {
    name: "Ride and help requests",
    importance: Notifications.AndroidImportance.MAX,
    sound: "default",
    vibrationPattern: [0, 400, 200, 400, 200, 400],
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
  });
  await Notifications.setNotificationChannelAsync("default", {
    name: "Updates",
    importance: Notifications.AndroidImportance.HIGH,
    sound: "default",
  });
}

/** Asks once for permission and registers this phone for the signed-in person. Never throws. */
export async function registerThisPhone(): Promise<"ok" | "denied" | "unsupported"> {
  if (!pushSupported || !supabase || !projectId) return "unsupported";
  try {
    await channels(); // Android 13+ only asks for permission once a channel exists.
    let { status } = await Notifications.getPermissionsAsync();
    if (status !== "granted") ({ status } = await Notifications.requestPermissionsAsync());
    if (status !== "granted") return "denied";
    const token = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
    const { error } = await supabase.rpc("register_push_token", { p_token: token, p_platform: Platform.OS === "ios" ? "ios" : "android" });
    if (error) return "unsupported";
    myToken = token;
    return "ok";
  } catch {
    return "unsupported";
  }
}

/** On sign-out: stop alerts for this person on this phone. */
export async function forgetThisPhone() {
  if (!supabase || !myToken) return;
  await supabase.rpc("forget_push_token", { p_token: myToken });
  myToken = null;
}

/** The notification a tapped alert is about, or null. */
export function tappedNotificationId(response: Notifications.NotificationResponse | null): string | null {
  const id = response?.notification.request.content.data?.notification_id;
  return typeof id === "string" ? id : null;
}
