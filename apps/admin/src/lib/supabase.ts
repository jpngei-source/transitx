"use client";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "";

export const isConfigured = url.startsWith("https://") && key.length > 0;

/** Browser client with the public key only. The database enforces every admin permission. */
export const supabase: SupabaseClient | null = isConfigured
  ? createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true, storageKey: "transitx-admin" } })
  : null;
