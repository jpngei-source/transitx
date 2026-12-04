import { useEffect, useState } from "react";
import { supabase, uniqueTopic } from "./supabase";

// Screens that mark things read call inboxChanged(), so the tab badge updates at once.
const listeners = new Set<() => void>();
export function inboxChanged() {
  listeners.forEach((l) => l());
}

/** Unread notifications for the signed-in user: on start, every minute, on new ones, and on change. */
export function useUnreadCount(userId: string | null): number {
  const [count, setCount] = useState(0);

  useEffect(() => {
    if (!supabase || !userId) {
      setCount(0);
      return;
    }
    const client = supabase;
    let active = true;
    const refresh = async () => {
      const { count: c } = await client
        .from("notifications").select("id", { count: "exact", head: true }).eq("user_id", userId).is("read_at", null);
      if (active && typeof c === "number") setCount(c);
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 60_000);
    listeners.add(refresh);
    const channel = client
      .channel(uniqueTopic(`inbox-${userId}`))
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "notifications", filter: `user_id=eq.${userId}` },
        () => void refresh())
      .subscribe();
    return () => {
      active = false;
      clearInterval(timer);
      listeners.delete(refresh);
      void client.removeChannel(channel);
    };
  }, [userId]);

  return count;
}
