// POST /functions/v1/otp-verify   { channel: "email" | "sms", destination, code }
// Checks the code (attempts, expiry, lock) and, when it is right, returns a Supabase session
// for the person's existing account, or a new account on first sign-in.
//
// Deploy: supabase functions deploy otp-verify --no-verify-jwt

import { clientIp, cors, json } from "../_shared/otp/http.ts";
import { verifyCode } from "../_shared/otp/service.ts";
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
    const reply = await verifyCode(deps, body, clientIp(req));
    return json(reply.status, reply.body);
  } catch (e) {
    console.error("otp-verify failed:", (e as Error).message);
    return json(500, { error: "Something went wrong. Please try again." });
  }
});
