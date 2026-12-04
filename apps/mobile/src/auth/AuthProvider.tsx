import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "../lib/supabase";

export type TrustBadge = "basic" | "contact_verified" | "identity_verified" | "provider_pending" | "provider_verified";
export type AppMode = "travel" | "provide";

export type Profile = {
  id: string;
  display_name: string;
  phone: string | null;
  current_mode: AppMode;
  preferred_language: string;
};

/** Name the database gives an account before the user has typed one. */
export const PLACEHOLDER_NAME = "TransitX user";

type AuthState = {
  ready: boolean;
  session: Session | null;
  profile: Profile | null;
  badge: TrustBadge | null;
  refreshProfile: () => Promise<void>;
  sendCode: (phoneE164: string) => Promise<void>;
  verifyCode: (phoneE164: string, code: string) => Promise<void>;
  updateProfile: (changes: Partial<Pick<Profile, "display_name" | "current_mode" | "preferred_language">>) => Promise<void>;
  signOut: () => Promise<void>;
  /** Travel or Drive & Earn. Saved to the profile when signed in. */
  mode: AppMode;
  setMode: (m: AppMode) => Promise<void>;
};

const AuthContext = createContext<AuthState | null>(null);

function requireClient() {
  if (!supabase) throw new Error("backend-missing");
  return supabase;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(!supabase);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [badge, setBadge] = useState<TrustBadge | null>(null);
  const [localMode, setLocalMode] = useState<AppMode>("travel");

  const loadProfile = useCallback(async (s: Session | null) => {
    if (!supabase || !s) {
      setProfile(null);
      setBadge(null);
      return;
    }
    const [{ data: p }, { data: b }] = await Promise.all([
      supabase
        .from("profiles")
        .select("id, display_name, phone, current_mode, preferred_language")
        .eq("id", s.user.id)
        .maybeSingle(),
      supabase.rpc("trust_badge", { p_user: s.user.id }),
    ]);
    setProfile((p as Profile | null) ?? null);
    setBadge((b as TrustBadge | null) ?? null);
  }, []);

  useEffect(() => {
    if (!supabase) return;
    let active = true;
    supabase.auth.getSession().then(async ({ data }) => {
      if (!active) return;
      setSession(data.session);
      await loadProfile(data.session);
      setReady(true);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_event, s) => {
      setSession(s);
      void loadProfile(s);
    });
    return () => {
      active = false;
      sub.subscription.unsubscribe();
    };
  }, [loadProfile]);

  const value = useMemo<AuthState>(
    () => ({
      ready,
      session,
      profile,
      badge,
      refreshProfile: () => loadProfile(session),
      sendCode: async (phone) => {
        const { error } = await requireClient().auth.signInWithOtp({ phone });
        if (error) throw error;
      },
      verifyCode: async (phone, code) => {
        const { data, error } = await requireClient().auth.verifyOtp({ phone, token: code, type: "sms" });
        if (error) throw error;
        setSession(data.session);
        await loadProfile(data.session);
      },
      updateProfile: async (changes) => {
        if (!session) throw new Error("not-signed-in");
        const { error } = await requireClient().from("profiles").update(changes).eq("id", session.user.id);
        if (error) throw error;
        await loadProfile(session);
      },
      mode: profile?.current_mode ?? localMode,
      setMode: async (m) => {
        setLocalMode(m);
        if (session && supabase) {
          const { error } = await supabase.from("profiles").update({ current_mode: m }).eq("id", session.user.id);
          if (!error) await loadProfile(session);
        }
      },
      signOut: async () => {
        await requireClient().auth.signOut();
        setSession(null);
        setProfile(null);
        setBadge(null);
      },
    }),
    [ready, session, profile, badge, localMode, loadProfile],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
