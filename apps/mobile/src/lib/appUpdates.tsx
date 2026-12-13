// Keeps the installed app current without reinstalling.
//
//  * Over-the-air updates (expo-updates): new screens and fixes are published to the "preview" or
//    "production" channel and downloaded when the app opens or comes back to the front. Once one is
//    downloaded the app offers "Restart to update"; if the person ignores it, the next launch uses it.
//  * New APKs: changes to native parts can't travel over the air. The owner raises the latest version
//    on the admin Pilot page, and phones running an older version offer the download link.
//
// In Expo Go and development builds expo-updates is off, so only the version check runs.

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { AppState, Linking } from "react-native";
import Constants from "expo-constants";
import * as Updates from "expo-updates";
import { supabase } from "./supabase";

export type UpdateCheck = "idle" | "checking" | "upToDate" | "failed";

type AppUpdates = {
  /** The version this phone is running, for example "1.0.0". */
  version: string;
  /** A downloaded update is waiting for a restart. */
  readyToRestart: boolean;
  /** The owner has released a newer APK than this one. */
  newerApk: { version: string; url: string } | null;
  check: UpdateCheck;
  checkNow: () => Promise<void>;
  restart: () => void;
  openDownload: () => void;
  dismissed: boolean;
  dismiss: () => void;
};

const Ctx = createContext<AppUpdates | null>(null);

/** "1.2.10" > "1.2.9": compares each number in turn. */
export function isNewerVersion(candidate: string, current: string): boolean {
  const a = candidate.split(".").map((p) => Number.parseInt(p, 10) || 0);
  const b = current.split(".").map((p) => Number.parseInt(p, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return false;
}

const RECHECK_MS = 30 * 60 * 1000;

export function AppUpdatesProvider({ children }: { children: ReactNode }) {
  const version = (Updates.isEnabled ? Updates.runtimeVersion : null) ?? Constants.expoConfig?.version ?? "1.0.0";
  const [readyToRestart, setReady] = useState(false);
  const [newerApk, setNewerApk] = useState<AppUpdates["newerApk"]>(null);
  const [check, setCheck] = useState<UpdateCheck>("idle");
  const [dismissed, setDismissed] = useState(false);
  const lastCheck = useRef(0);
  const running = useRef(false);

  const checkNow = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    lastCheck.current = Date.now();
    setCheck("checking");
    let failed = false;
    let found = false;
    try {
      if (supabase) {
        const { data, error } = await supabase.rpc("app_update_info");
        const row = (data as { latest_app_version: string; download_url: string | null }[] | null)?.[0];
        if (error) failed = true;
        else if (row?.download_url && isNewerVersion(row.latest_app_version, version)) {
          setNewerApk({ version: row.latest_app_version, url: row.download_url });
          found = true;
        } else setNewerApk(null);
      }
      if (Updates.isEnabled && !__DEV__) {
        const result = await Updates.checkForUpdateAsync();
        if (result.isAvailable) {
          const fetched = await Updates.fetchUpdateAsync();
          if (fetched.isNew) {
            setReady(true);
            setDismissed(false);
            found = true;
          }
        }
      }
    } catch {
      failed = true;
    } finally {
      running.current = false;
      setCheck(failed && !found ? "failed" : found ? "idle" : "upToDate");
    }
  }, [version]);

  useEffect(() => {
    void checkNow();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active" && Date.now() - lastCheck.current > RECHECK_MS) void checkNow();
    });
    return () => sub.remove();
  }, [checkNow]);

  const restart = useCallback(() => { void Updates.reloadAsync().catch(() => undefined); }, []);
  const openDownload = useCallback(() => { if (newerApk) void Linking.openURL(newerApk.url).catch(() => undefined); }, [newerApk]);
  const dismiss = useCallback(() => setDismissed(true), []);

  return (
    <Ctx.Provider value={{ version, readyToRestart, newerApk, check, checkNow, restart, openDownload, dismissed, dismiss }}>
      {children}
    </Ctx.Provider>
  );
}

export function useAppUpdates(): AppUpdates {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useAppUpdates must be used inside AppUpdatesProvider");
  return ctx;
}
