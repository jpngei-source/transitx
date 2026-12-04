// POST /functions/v1/mpesa-stk-push
// Starts an M-Pesa STK Push that tops up the signed-in user's Sojona wallet.
//
// Body: { amount: whole shillings, phone: "07..." | "2547..." }
//
// The amount must sit within the top-up limits in fee_settings (KSh 10 to 1,000 by default); the
// database checks the same limits again when the payment is recorded. The wallet is credited only
// when the payment is confirmed with Safaricom (see mpesa-callback and mpesa-reconcile), once.
//
// Sandbox or live is set by the MPESA_ENV server secret. Live payments need the MPESA_PROD_*
// secrets, which only the owner enters.

import { createClient } from "jsr:@supabase/supabase-js@2";
import { darajaEnvironment, darajaFromEnv } from "../_shared/payments/config.ts";
import { normaliseKenyanPhone } from "../_shared/payments/mpesa-daraja.ts";
import { PaymentError } from "../_shared/payments/types.ts";

// A user can have only a few top-ups waiting at once, so a stuck phone can't be spammed with prompts.
const MAX_PENDING = 3;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(405, { error: "Method not allowed" });

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const authHeader = req.headers.get("Authorization") ?? "";
  const userClient = createClient(supabaseUrl, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: auth } = await userClient.auth.getUser();
  if (!auth?.user) return json(401, { error: "Sign in to top up." });

  let environment: "sandbox" | "production";
  try {
    environment = darajaEnvironment();
  } catch {
    return json(503, { error: "Top-ups are not available right now." });
  }

  let input: { amount?: unknown; phone?: unknown };
  try {
    input = await req.json();
  } catch {
    return json(400, { error: "Invalid JSON body." });
  }

  const admin = createClient(supabaseUrl, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: settings, error: settingsError } = await admin
    .from("fee_settings")
    .select("topup_min_minor, topup_max_minor, currency")
    .eq("id", 1)
    .single();
  if (settingsError || !settings) return json(503, { error: "Top-ups are not available right now." });
  const min = Number(settings.topup_min_minor) / 100;
  const max = Number(settings.topup_max_minor) / 100;

  const amount = Number(input.amount);
  if (!Number.isInteger(amount) || amount < min || amount > max) {
    return json(400, { error: `Top up a whole number of shillings from KSh ${min} to KSh ${max.toLocaleString("en-KE")}.` });
  }

  let phone: string;
  try {
    phone = normaliseKenyanPhone(String(input.phone ?? ""));
  } catch (e) {
    return json(400, { error: (e as Error).message });
  }

  const { count } = await admin
    .from("payment_intents")
    .select("id", { count: "exact", head: true })
    .eq("user_id", auth.user.id)
    .eq("status", "pending")
    .gt("created_at", new Date(Date.now() - 10 * 60_000).toISOString());
  if ((count ?? 0) >= MAX_PENDING) {
    return json(429, { error: "You have top-ups waiting. Finish them on your phone, or try again in a few minutes." });
  }

  const reference = "SOJONA";
  const description = "Sojona wallet top-up";
  const { data: intent, error: insertError } = await admin
    .from("payment_intents")
    .insert({
      user_id: auth.user.id,
      provider: "mpesa-daraja",
      environment,
      purpose: "wallet_topup",
      amount,
      currency: settings.currency,
      payer_phone: phone,
      reference,
      description,
    })
    .select("id")
    .single();
  if (insertError || !intent) return json(500, { error: "Could not record the top-up." });

  try {
    const result = await darajaFromEnv().collect({
      intentId: intent.id,
      amount,
      currency: "KES",
      payerPhone: phone,
      reference,
      description,
    });
    await admin.from("payment_intents").update({ provider_ref: result.providerRef }).eq("id", intent.id);
    return json(200, { intentId: intent.id, status: "pending", message: result.customerMessage });
  } catch (e) {
    const message = e instanceof PaymentError ? e.message : "M-Pesa is unavailable. Please try again.";
    console.error("stk push failed", intent.id, e instanceof PaymentError ? e.detail : e);
    await admin
      .from("payment_intents")
      .update({ status: "failed", status_detail: message })
      .eq("id", intent.id);
    return json(502, { intentId: intent.id, status: "failed", error: message });
  }
});
