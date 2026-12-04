// POST /functions/v1/mpesa-reconcile
// Re-checks the signed-in user's M-Pesa payments that are still pending, by asking
// Safaricom directly (queryStatus), and records any final result.
//
// Why: a callback can arrive while Safaricom is still processing, or the confirmation
// query can be rate limited (HTTP 429), or the callback can be lost. In each case the
// payment stays pending; this function settles it. The app can call it when the
// payer returns to the payment screen. A scheduled, all-users version is a later step.
//
// Only payments older than MIN_AGE_MS are checked (give the callback a chance first),
// at most MAX_PER_RUN per call, spaced out to stay under Daraja's rate limit.

import { createClient } from "jsr:@supabase/supabase-js@2";
import { darajaEnvironment, darajaFromEnv } from "../_shared/payments/config.ts";
import { settleConfirmed } from "../_shared/payments/settle.ts";

const MIN_AGE_MS = 20_000;
const MAX_PER_RUN = 5;
const SPACING_MS = 1_500;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(405, { error: "Method not allowed" });

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const userClient = createClient(supabaseUrl, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
  });
  const { data: auth } = await userClient.auth.getUser();
  if (!auth?.user) return json(401, { error: "Sign in first." });

  const admin = createClient(supabaseUrl, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const cutoff = new Date(Date.now() - MIN_AGE_MS).toISOString();
  const { data: pending, error } = await admin
    .from("payment_intents")
    .select("id, amount, provider_ref")
    .eq("user_id", auth.user.id)
    .eq("provider", "mpesa-daraja")
    .eq("environment", darajaEnvironment())
    .eq("status", "pending")
    .not("provider_ref", "is", null)
    .lt("created_at", cutoff)
    .order("created_at", { ascending: true })
    .limit(MAX_PER_RUN);
  if (error) return json(500, { error: "Could not read pending payments." });

  const provider = darajaFromEnv();
  const results: Array<{ intentId: string; status: string; detail?: string }> = [];
  for (const [i, intent] of (pending ?? []).entries()) {
    if (i > 0) await new Promise((r) => setTimeout(r, SPACING_MS));
    try {
      const confirmed = await provider.queryStatus(intent.provider_ref as string);
      const status = await settleConfirmed(admin, intent, confirmed);
      results.push({ intentId: intent.id, status, detail: confirmed.detail });
    } catch (e) {
      console.error("mpesa reconcile query failed", intent.id, e);
      results.push({ intentId: intent.id, status: "pending", detail: "Could not reach M-Pesa; try again shortly." });
    }
  }
  return json(200, { checked: results.length, results });
});
