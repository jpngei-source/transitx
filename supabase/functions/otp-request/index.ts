// POST /functions/v1/otp-request   { channel: "email" | "sms", destination }
// Sends a sign-in code by email or SMS through whichever provider the admin settings name.
// Limits (resend wait, hourly, daily, per device) are enforced in the database before anything is sent.
//
// Deploy: supabase functions deploy otp-request --no-verify-jwt
// Secrets: see docs/decisions/0007-provider-independent-sign-in-codes.md

import { clientIp, cors, json } from "../_shared/otp/http.ts";
import { requestCode } from "../_shared/otp/service.ts";
import { supabaseDeps } from "../_shared/otp/supabase.ts";

const deps = supabaseDeps();

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json(405, { error: "Method not allowed" });
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json(400, { error: "Invalid request." });
  }
  try {
    const reply = await requestCode(deps, body, clientIp(req));
    return json(reply.status, reply.body);
  } catch (e) {
    console.error("otp-request failed:", (e as Error).message);
    return json(500, { error: "Something went wrong. Please try again." });
  }
});
