// POST /functions/v1/send-sms
// Supabase Auth "Send SMS" HTTP hook: sends sign-in codes through Africa's Talking.
// Deploy with JWT verification off (Supabase Auth signs the request itself):
//   supabase functions deploy send-sms --no-verify-jwt
// Secrets: SEND_SMS_HOOK_SECRET (shown by the dashboard when the hook is created),
//          AT_USERNAME, AT_API_KEY, optional AT_SENDER_ID.

import { verifyWebhook, WebhookError } from "../_shared/sms/webhook.ts";
import { otpMessage, sendSms } from "../_shared/sms/africastalking.ts";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

// Auth hooks report failure as { error: { http_code, message } }; the message reaches the app.
const hookError = (status: number, message: string) => json(status, { error: { http_code: status, message } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const secret = Deno.env.get("SEND_SMS_HOOK_SECRET");
  const username = Deno.env.get("AT_USERNAME");
  const apiKey = Deno.env.get("AT_API_KEY");
  if (!secret || !username || !apiKey) {
    console.error("send-sms: secrets not set");
    return hookError(500, "SMS service is not configured.");
  }

  const body = await req.text();
  try {
    await verifyWebhook(
      secret,
      {
        id: req.headers.get("webhook-id"),
        timestamp: req.headers.get("webhook-timestamp"),
        signature: req.headers.get("webhook-signature"),
      },
      body,
    );
  } catch (e) {
    if (e instanceof WebhookError) return hookError(401, "Unauthorised");
    throw e;
  }

  let phone: string | undefined;
  let otp: string | undefined;
  try {
    const event = JSON.parse(body);
    phone = event?.user?.phone;
    otp = event?.sms?.otp;
  } catch {
    // fall through
  }
  if (!phone || !otp) return hookError(400, "Bad hook payload");

  try {
    await sendSms({ username, apiKey, senderId: Deno.env.get("AT_SENDER_ID") || undefined }, phone, otpMessage(otp));
  } catch (e) {
    // Never log the code or the full number.
    console.error("send-sms failed for ...", phone.slice(-3), (e as Error).message);
    return hookError(502, "We could not send the SMS code. Please try again shortly.");
  }
  return json(200, {});
});
