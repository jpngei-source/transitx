// POST /functions/v1/otp-webhook?provider=ping_africa
// Delivery reports from the SMS provider, so the admin site can show which codes reached phones.
// Ping Africa signs each report: X-Webhook-Signature: sha256=<HMAC-SHA256 of the body>.
//
// Deploy: supabase functions deploy otp-webhook --no-verify-jwt
// Secret: PING_AFRICA_WEBHOOK_SECRET (from the Ping Africa dashboard when the webhook is registered)

import { createClient } from "jsr:@supabase/supabase-js@2";
import { pingReport, verifyPingSignature } from "../_shared/otp/providers.ts";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const provider = new URL(req.url).searchParams.get("provider") ?? "ping_africa";
  if (provider !== "ping_africa") return new Response("Unknown provider", { status: 404 });

  const secret = Deno.env.get("PING_AFRICA_WEBHOOK_SECRET");
  if (!secret) {
    console.error("otp-webhook: PING_AFRICA_WEBHOOK_SECRET not set");
    return new Response("Not configured", { status: 500 });
  }
  const body = await req.text();
  if (!(await verifyPingSignature(secret, body, req.headers.get("x-webhook-signature")))) {
    return new Response("Unauthorised", { status: 401 });
  }
  let report;
  try {
    report = pingReport(JSON.parse(body));
  } catch {
    return new Response("Bad payload", { status: 400 });
  }
  if (!report) return new Response("ignored", { status: 200 });
  const { error } = await admin.rpc("otp_delivery_report", {
    p_provider: provider, p_message_id: report.messageId, p_status: report.status,
  });
  if (error) {
    console.error("otp-webhook:", error.message);
    return new Response("Retry later", { status: 500 });
  }
  return new Response("ok", { status: 200 });
});
