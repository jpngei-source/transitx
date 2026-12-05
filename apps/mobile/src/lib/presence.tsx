import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppState } from "react-native";
import { useAuth } from "../auth/AuthProvider";
import { supabase } from "./supabase";
import { watchPosition } from "./location";
import { useI18n } from "../i18n";
import { askBackgroundPermission, startOnlineInBackground, stopOnlineInBackground } from "./backgroundLocation";

// Whether the signed-in person is online as a rider, kept for the whole app. Going online is always a
// tap on the Go online screen; this only keeps a rider who did that reachable while the app is open:
// it checks in every minute (the server drops riders it hasn't heard from for 5 minutes) and, when the
// rider is on GPS, sends their position as they move, whichever screen they are on.

type Presence = {
  online: boolean;
  onlineUntil: string | null;
  /** Read the status again, e.g. after going online or offline. */
  refresh: () => Promise<void>;
  goOffline: () => Promise<string | null>;
  /** True while the installed app keeps the rider reachable in the background. */
  inBackground: boolean;
  /** Asks for "Allow all the time" location and starts background mode. */
  enableBackground: () => Promise<boolean>;
};

const PresenceContext = createContext<Presence>({
  online: false, onlineUntil: null, refresh: async () => undefined, goOffline: async () => null,
  inBackground: false, enableBackground: async () => false,
});

export const usePresence = () => useContext(PresenceContext);

const CHECK_IN_MS = 60_000;

export function PresenceProvider({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  const { t } = useI18n();
  const [inBackground, setInBackground] = useState(false);
  const [online, setOnline] = useState(false);
  const [onlineUntil, setOnlineUntil] = useState<string | null>(null);
  const [onGps, setOnGps] = useState(false);
  const [active, setActive] = useState(AppState.currentState === "active");
  const userId = session?.user.id ?? null;

  const refresh = useCallback(async () => {
    if (!supabase || !userId) {
      setOnline(false);
      return;
    }
    const { data, error } = await supabase.rpc("my_driver_status");
    if (error) return;
    const s = (data as { online: boolean; online_until: string | null; location_name: string | null }[] | null)?.[0];
    setOnline(!!s?.online);
    setOnlineUntil(s?.online ? s.online_until : null);
    // A rider who picked a named area instead of the phone's position is not followed by GPS.
    setOnGps(!!s?.online && !s.location_name);
  }, [userId]);

  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => {
      setActive(s === "active");
      if (s === "active") void refresh();
    });
    return () => sub.remove();
  }, [refresh]);

  // Check in once a minute while online and the app is open.
  useEffect(() => {
    if (!supabase || !online || !active) return;
    const client = supabase;
    const checkIn = async () => {
      const { data, error } = await client.rpc("driver_still_here");
      if (!error && data === false) void refresh();
    };
    void checkIn();
    const id = setInterval(() => void checkIn(), CHECK_IN_MS);
    return () => clearInterval(id);
  }, [online, active, refresh]);

  // In the installed app, with "Allow all the time" location, a rider stays reachable while using other
  // apps: a foreground service sends the position every 30 seconds. Stops as soon as they go offline.
  const startBackground = useCallback(async () => {
    const ok = await startOnlineInBackground(t.presence.serviceTitle, t.presence.serviceBody);
    setInBackground(ok);
    return ok;
  }, [t]);
  useEffect(() => {
    if (online && onGps) void startBackground();
    else {
      void stopOnlineInBackground();
      setInBackground(false);
    }
  }, [online, onGps, startBackground]);

  const enableBackground = useCallback(async () => {
    if (!(await askBackgroundPermission())) return false;
    return online && onGps ? startBackground() : true;
  }, [online, onGps, startBackground]);

  // Otherwise follow a GPS rider's position while the app is open, so passengers see where they really are.
  const stopWatch = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!supabase || !online || !onGps || !active || inBackground) return;
    const client = supabase;
    let cancelled = false;
    void watchPosition((p) => { void client.rpc("update_driver_location", { p_lat: p.lat, p_lng: p.lng, p_location_name: null }); }, 10_000, 15)
      .then((stop) => { if (cancelled) stop(); else stopWatch.current = stop; });
    return () => { cancelled = true; stopWatch.current?.(); stopWatch.current = null; };
  }, [online, onGps, active, inBackground]);

  const goOffline = useCallback(async () => {
    if (!supabase) return null;
    const { error } = await supabase.rpc("go_offline");
    await stopOnlineInBackground();
    await refresh();
    return error ? error.message : null;
  }, [refresh]);

  const value = useMemo(() => ({ online, onlineUntil, refresh, goOffline, inBackground, enableBackground }),
    [online, onlineUntil, refresh, goOffline, inBackground, enableBackground]);
  return <PresenceContext.Provider value={value}>{children}</PresenceContext.Provider>;
}
