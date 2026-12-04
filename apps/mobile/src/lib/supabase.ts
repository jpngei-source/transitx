// Supabase client for the app. Only the project URL and the publishable (anon) key are used
// here; both are public by design and every table is protected by row-level security.
// Privileged keys never appear in the app.

import AsyncStorage from "@react-native-async-storage/async-storage";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const url = process.env.EXPO_PUBLIC_SUPABASE_URL ?? "";
const publishableKey = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "";

/** False in builds made without server settings: the app then says so instead of faking data. */
export const isBackendConfigured = url.startsWith("https://") && publishableKey.length > 0;

export const supabase: SupabaseClient | null = isBackendConfigured
  ? createClient(url, publishableKey, {
      auth: {
        storage: AsyncStorage,
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: false,
      },
    })
  : null;

let topicCount = 0;
/**
 * A realtime channel name that no other subscription uses. supabase.channel(name) hands back the
 * existing channel when the name is taken, and adding listeners to an already-subscribed channel
 * throws ("cannot add postgres_changes callbacks ... after subscribe()"). Two screens watching the
 * same wallet or ride at once would hit that, so every subscription gets its own name.
 */
export function uniqueTopic(name: string): string {
  topicCount += 1;
  return `${name}-${topicCount}-${Math.random().toString(36).slice(2, 8)}`;
}
