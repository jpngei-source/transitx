// POST /functions/v1/mpesa-callback/<MPESA_CALLBACK_TOKEN>
// Receives Safaricom's STK Push result. Deploy with JWT verification off (Safaricom sends no
// Supabase token): `supabase functions deploy mpesa-callback --no-verify-jwt`.
//
// Daraja callbacks are not signed, so this function:
//   1. ignores requests whose path token does not match the server secret,
//   2. uses the callback only to learn which payment to check,
//   3. confirms the result directly with Safaricom before changing anything,
//   4. updates only payments that are still pending (replays change nothing).

import { createClient } from "jsr:@supabase/supabase-js@2";
import { callbackTokens, darajaEnvironment, darajaFromEnv } from "../_shared/payments/config.ts";
import { settleConfirmed } from "../_shared/payments/settle.ts";

// Safaricom only needs an acknowledgement; it does not act on our result.
const ack = () =>
  new Response(JSON.stringify({ ResultCode: 0, ResultDesc: "Accepted" }), {
    headers: { "Content-Type": "application/json" },
  });

function tokenMatches(given: string, expected: string): boolean {
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const given = new URL(req.url).pathname.split("/").filter(Boolean).at(-1) ?? "";
  let accepted: string[];
  try {
    accepted = callbackTokens().accepted;
  } catch {
    return new Response("Not found", { status: 404 });
  }
  if (!accepted.some((t) => tokenMatches(given, t))) return new Response("Not found", { status: 404 });

  const provider = darajaFromEnv();
  let claimed;
  try {
    claimed = provider.parseCallback(await req.json());
  } catch (e) {
    console.warn("unrecognised mpesa callback", e);
    return ack();
  }

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: intent } = await admin
    .from("payment_intents")
    .select("id, amount, status")
    .eq("provider_ref", claimed.providerRef)
    .eq("environment", darajaEnvironment())
    .maybeSingle();
  if (!intent || intent.status !== "pending") return ack();

  const confirmed = await provider.queryStatus(claimed.providerRef).catch((e) => {
    console.error("mpesa status query failed", intent.id, e);
    return null;
  });
  if (!confirmed || confirmed.status === "pending") return ack(); // re-checked later by mpesa-reconcile

  await settleConfirmed(admin, intent, confirmed, { amount: claimed.amount, receipt: claimed.receipt });
  return ack();
});
