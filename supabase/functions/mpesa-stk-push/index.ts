// POST /functions/v1/mpesa-stk-push
// Starts an M-Pesa STK Push for the signed-in user.
//
// SANDBOX STAGE: the amount comes from the request so the integration can be tested
// end to end. Before production, this function will take a booking id instead and read
// the amount from the booking on the server, so a client can never choose its own price.

import { createClient } from "jsr:@supabase/supabase-js@2";
import { darajaEnvironment, darajaFromEnv } from "../_shared/payments/config.ts";
import { normaliseKenyanPhone } from "../_shared/payments/mpesa-daraja.ts";
import { PaymentError } from "../_shared/payments/types.ts";

const SANDBOX_MAX_KES = 1000;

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
  if (!auth?.user) return json(401, { error: "Sign in to pay." });

  if (darajaEnvironment() !== "sandbox") {
    return json(403, { error: "Live payments are not enabled yet." });
  }

  let input: { amount?: unknown; phone?: unknown; reference?: unknown; description?: unknown };
  try {
    input = await req.json();
  } catch {
    return json(400, { error: "Invalid JSON body." });
  }
  const amount = Number(input.amount);
  if (!Number.isInteger(amount) || amount < 1 || amount > SANDBOX_MAX_KES) {
    return json(400, { error: `Amount must be a whole number of shillings from 1 to ${SANDBOX_MAX_KES}.` });
  }

  let phone: string;
  try {
    phone = normaliseKenyanPhone(String(input.phone ?? ""));
  } catch (e) {
    return json(400, { error: (e as Error).message });
  }

  const admin = createClient(supabaseUrl, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const reference = String(input.reference ?? "TRANSITX").slice(0, 12);
  const description = String(input.description ?? "TransitX test").slice(0, 60);

  const { data: intent, error: insertError } = await admin
    .from("payment_intents")
    .insert({
      user_id: auth.user.id,
      provider: "mpesa-daraja",
      environment: "sandbox",
      amount,
      currency: "KES",
      payer_phone: phone,
      reference,
      description,
    })
    .select("id")
    .single();
  if (insertError || !intent) return json(500, { error: "Could not record the payment." });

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
