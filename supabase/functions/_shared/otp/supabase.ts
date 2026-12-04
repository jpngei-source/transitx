// Connects the provider-independent sign-in code service to Supabase (Deno only).
//
// Accounts stay in Supabase Auth and are found by their verified phone or email, so changing
// the SMS or email provider never touches them. After the code checks out, the person is signed
// in by setting a long random password on their account for a moment, exchanging it for a
// session, and replacing it again at once. Nobody ever sees or uses these passwords.

import { createClient, type SupabaseClient } from "jsr:@supabase/supabase-js@2";
import type { Channel } from "./core.ts";
import type { OtpDeps, Session, Settings } from "./service.ts";

const noPersist = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };

function randomPassword(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  // Ends with a mix of character kinds so any password-strength rule on the project is met.
  return btoa(String.fromCharCode(...bytes)).replace(/[^A-Za-z0-9]/g, "") + "aA1!";
}

export function supabaseDeps(): OtpDeps {
  const url = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const admin: SupabaseClient = createClient(url, serviceKey, noPersist);

  const rpc = async <T>(fn: string, args: Record<string, unknown>): Promise<T> => {
    const { data, error } = await admin.rpc(fn, args);
    if (error) throw new Error(`${fn}: ${error.message}`);
    return data as T;
  };

  return {
    env: (key) => Deno.env.get(key),
    async settings(): Promise<Settings> {
      const { data, error } = await admin.from("otp_settings")
        .select("sms_primary, sms_fallback, email_provider, code_ttl_seconds").eq("id", 1).single();
      if (error || !data) throw new Error(`otp_settings: ${error?.message ?? "missing"}`);
      return data as Settings;
    },
    rpc,

    async findOrCreateUser(channel: Channel, destination: string): Promise<string> {
      const existing = await rpc<string | null>("auth_user_for_contact", { p_channel: channel, p_destination: destination });
      if (existing) {
        // The code proved they own this phone or email, so mark it confirmed if it was not already.
        await admin.auth.admin.updateUserById(existing, channel === "sms" ? { phone_confirm: true } : { email_confirm: true });
        return existing;
      }
      const { data, error } = await admin.auth.admin.createUser(
        channel === "sms"
          ? { phone: destination, phone_confirm: true, password: randomPassword() }
          : { email: destination, email_confirm: true, password: randomPassword() },
      );
      if (data?.user) return data.user.id;
      // Two sign-ins at the same moment: the other one created the account first.
      const raced = await rpc<string | null>("auth_user_for_contact", { p_channel: channel, p_destination: destination });
      if (raced) return raced;
      throw new Error(`createUser: ${error?.message ?? "no user"}`);
    },

    async createSession(userId: string, channel: Channel, destination: string): Promise<Session> {
      for (let tryNumber = 1; tryNumber <= 2; tryNumber++) {
        const password = randomPassword();
        const set = await admin.auth.admin.updateUserById(userId, { password });
        if (set.error) throw new Error(`set password: ${set.error.message}`);
        const client = createClient(url, serviceKey, noPersist);
        const { data, error } = await client.auth.signInWithPassword(
          channel === "sms" ? { phone: destination, password } : { email: destination, password },
        );
        // Replace the password straight away, whether or not the sign-in worked.
        await admin.auth.admin.updateUserById(userId, { password: randomPassword() });
        if (data?.session) {
          const s = data.session;
          return { access_token: s.access_token, refresh_token: s.refresh_token, expires_in: s.expires_in, expires_at: s.expires_at };
        }
        // A sign-in for the same account at the same moment can replace the password in between; try once more.
        if (tryNumber === 2) throw new Error(`sign in: ${error?.message ?? "no session"}`);
      }
      throw new Error("unreachable");
    },
  };
}
