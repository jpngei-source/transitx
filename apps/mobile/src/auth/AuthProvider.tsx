import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "../lib/supabase";
import { forgetThisPhone } from "../lib/push";
import { stopOnlineInBackground } from "../lib/backgroundLocation";

export type TrustBadge = "basic" | "contact_verified" | "identity_verified" | "id_submitted" | "provider_pending" | "provider_verified";
export type AppMode = "travel" | "provide";
export type CodeChannel = "email" | "sms";

/** A refusal from the sign-in code functions, with the server's own wording for the person. */
export class CodeError extends Error {
  constructor(message: string, readonly status: number, readonly retryAfter?: number, readonly attemptsLeft?: number) {
    super(message);
  }
}

export type CodeSent = { sentTo: string; expiresIn: number; resendIn: number };

/** Which ways of receiving a code are switched on (set on the admin site). Email only until told otherwise. */
export async function codeChannels(): Promise<Record<CodeChannel, boolean>> {
  if (!supabase) return { email: true, sms: false };
  const { data, error } = await supabase.rpc("otp_channels");
  const row = (data as { email: boolean; sms: boolean }[] | null)?.[0];
  if (error || !row) return { email: true, sms: false };
  return { email: row.email, sms: row.sms };
}

export type Profile = {
  id: string;
  display_name: string;
  phone: string | null;
  current_mode: AppMode;
  preferred_language: string;
};

/** Name the database gives an account before the user has typed one. */
export const PLACEHOLDER_NAME = "Sojona user";

type AuthState = {
  ready: boolean;
  session: Session | null;
  profile: Profile | null;
  badge: TrustBadge | null;
  refreshProfile: () => Promise<void>;
  /** Sends a sign-in code by email or SMS. destination is an email address or a Kenyan mobile number. */
  sendCode: (channel: CodeChannel, destination: string) => Promise<CodeSent>;
  /** Checks the code on the server and signs in to the account for that email or number. */
  verifyCode: (channel: CodeChannel, destination: string, code: string) => Promise<void>;
  updateProfile: (changes: Partial<Pick<Profile, "display_name" | "current_mode" | "preferred_language">>) => Promise<void>;
  signOut: () => Promise<void>;
  /** Permanently deletes the account (Google Play requirement). Throws with the server's message. */
  deleteAccount: (confirm: string) => Promise<void>;
  /** Travel or Drive & Earn. Saved to the profile when signed in. */
  mode: AppMode;
  setMode: (m: AppMode) => Promise<void>;
};

const AuthContext = createContext<AuthState | null>(null);

function requireClient() {
  if (!supabase) throw new Error("backend-missing");
  return supabase;
}

// Sign-in codes go through Sojona's own server functions, which hold the SMS and email
// provider keys. The app never sees a provider key and never talks to a provider directly.
async function callCodeFunction<T>(name: "otp-request" | "otp-verify", body: Record<string, string>): Promise<T> {
  const { data, error } = await requireClient().functions.invoke(name, { body });
  if (!error) return data as T;
  const response = (error as { context?: unknown }).context;
  if (response instanceof Response) {
    let payload: { error?: string; retry_after?: number; attempts_left?: number } = {};
    try {
      payload = await response.json();
    } catch {
      // not JSON: use the generic message below
    }
    throw new CodeError(payload.error ?? "", response.status, payload.retry_after, payload.attempts_left);
  }
  throw new CodeError("", 0);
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
      sendCode: async (channel, destination) => {
        const r = await callCodeFunction<{ sent_to: string; expires_in: number; resend_in: number }>(
          "otp-request", { channel, destination });
        return { sentTo: r.sent_to, expiresIn: r.expires_in, resendIn: r.resend_in };
      },
      verifyCode: async (channel, destination, code) => {
        const r = await callCodeFunction<{ session: { access_token: string; refresh_token: string } }>(
          "otp-verify", { channel, destination, code });
        const { data, error } = await requireClient().auth.setSession(r.session);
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
        // A phone that signs out stops ringing for this person and stops reporting their position.
        await stopOnlineInBackground();
        await requireClient().rpc("go_offline");
        await forgetThisPhone();
        await requireClient().auth.signOut();
        setSession(null);
        setProfile(null);
        setBadge(null);
      },
      deleteAccount: async (confirm: string) => {
        const client = requireClient();
        const uid = session?.user.id;
        if (!uid) throw new Error("Sign in first");
        await stopOnlineInBackground();
        // ID photos first: only the owner may remove their files, so the app does it while signed in.
        const bucket = client.storage.from("verification-documents");
        const { data: folders } = await bucket.list(uid, { limit: 1000 });
        for (const f of folders ?? []) {
          const { data: files } = await bucket.list(`${uid}/${f.name}`, { limit: 1000 });
          const paths = (files ?? []).map((x) => `${uid}/${f.name}/${x.name}`);
          if (paths.length) await bucket.remove(paths);
        }
        const { error } = await client.rpc("delete_my_account", { p_confirm: confirm });
        if (error) throw new Error(error.message);
        // The server already ended every session; this clears the one stored on this phone.
        await client.auth.signOut({ scope: "local" }).catch(() => undefined);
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
