import { useEffect } from "react";
import * as Notifications from "expo-notifications";
import { useAuth } from "../auth/AuthProvider";
import { supabase } from "../lib/supabase";
import { pushSupported, registerThisPhone, tappedNotificationId } from "../lib/push";
import { openNotice, type Notice } from "../lib/noticeRoute";
import { inboxChanged } from "../lib/inbox";

// Registers this phone for alerts after sign-in, and opens the right screen when an alert is tapped
// (also when the tap is what started the app).
export function PushKeeper() {
  const { session } = useAuth();
  const userId = session?.user.id ?? null;

  useEffect(() => {
    if (userId) void registerThisPhone();
  }, [userId]);

  useEffect(() => {
    if (!pushSupported || !userId || !supabase) return;
    const client = supabase;
    const open = async (id: string | null) => {
      if (!id) return;
      const { data } = await client.from("notifications")
        .select("id, kind, booking_id, journey_id, ride_id, data, read_at, created_at").eq("id", id).maybeSingle();
      if (!data) return;
      if (!data.read_at) {
        await client.rpc("mark_notifications_read", { p_ids: [id] });
        inboxChanged();
      }
      openNotice(data as Notice);
    };
    let cancelled = false;
    // Give the navigator a moment to mount when a tap launched the app.
    void Notifications.getLastNotificationResponseAsync().then((r) => {
      if (!cancelled && r) setTimeout(() => void open(tappedNotificationId(r)), 400);
    });
    const sub = Notifications.addNotificationResponseReceivedListener((r) => void open(tappedNotificationId(r)));
    return () => { cancelled = true; sub.remove(); };
  }, [userId]);

  return null;
}
