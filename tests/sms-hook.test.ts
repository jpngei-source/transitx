import { test } from "node:test";
import assert from "node:assert/strict";
import { signWebhook, verifyWebhook, WebhookError } from "../supabase/functions/_shared/sms/webhook.ts";
import { atEndpoint, otpMessage, sendSms, SmsError, toE164 } from "../supabase/functions/_shared/sms/africastalking.ts";

// Placeholder secret only (base64 of "test-secret-bytes-123").
const SECRET = `v1,whsec_${btoa("test-secret-bytes-123")}`;
const NOW = 1_800_000_000;

test("a correctly signed, recent hook request is accepted", async () => {
  const body = JSON.stringify({ user: { phone: "254700000001" }, sms: { otp: "123456" } });
  const signature = await signWebhook(SECRET, "msg_1", String(NOW), body);
  await verifyWebhook(SECRET, { id: "msg_1", timestamp: String(NOW), signature }, body, NOW);
});

test("a tampered body, wrong secret, stale timestamp or missing header is rejected", async () => {
  const body = '{"a":1}';
  const signature = await signWebhook(SECRET, "msg_1", String(NOW), body);
  const h = { id: "msg_1", timestamp: String(NOW), signature };
  await assert.rejects(verifyWebhook(SECRET, h, '{"a":2}', NOW), WebhookError);
  await assert.rejects(verifyWebhook(`v1,whsec_${btoa("other")}`, h, body, NOW), WebhookError);
  await assert.rejects(verifyWebhook(SECRET, h, body, NOW + 600), WebhookError);
  await assert.rejects(verifyWebhook(SECRET, { ...h, signature: null }, body, NOW), WebhookError);
});

test("one valid signature among several (secret rotation) is enough", async () => {
  const body = "{}";
  const good = await signWebhook(SECRET, "m", String(NOW), body);
  await verifyWebhook(SECRET, { id: "m", timestamp: String(NOW), signature: `v1,AAAA ${good}` }, body, NOW);
});

test("phones are sent in +254 form", () => {
  assert.equal(toE164("254712345678"), "+254712345678");
  assert.equal(toE164("+254 712 345 678"), "+254712345678");
  assert.equal(toE164("0712345678"), "+254712345678");
  assert.throws(() => toE164(""), SmsError);
});

test("sandbox and live endpoints", () => {
  assert.match(atEndpoint("sandbox"), /api\.sandbox\.africastalking\.com/);
  assert.match(atEndpoint("transitx"), /^https:\/\/api\.africastalking\.com/);
});

function fakeFetch(status: number, reply: unknown, seen: { url?: string; init?: RequestInit }[]): typeof fetch {
  return (async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    return new Response(typeof reply === "string" ? reply : JSON.stringify(reply), { status });
  }) as unknown as typeof fetch;
}

test("sendSms posts the code with the API key and sender ID", async () => {
  const seen: { url?: string; init?: RequestInit }[] = [];
  const ok = { SMSMessageData: { Recipients: [{ status: "Success", statusCode: 101 }] } };
  await sendSms({ username: "transitx", apiKey: "k", senderId: "TRANSITX", fetch: fakeFetch(201, ok, seen) }, "254712345678", otpMessage("654321"));
  const form = new URLSearchParams(String(seen[0].init!.body));
  assert.equal(form.get("to"), "+254712345678");
  assert.equal(form.get("from"), "TRANSITX");
  assert.equal(form.get("username"), "transitx");
  assert.match(form.get("message")!, /654321/);
  assert.equal((seen[0].init!.headers as Record<string, string>).apiKey, "k");
});

test("sendSms fails when Africa's Talking refuses or errors", async () => {
  const refused = { SMSMessageData: { Recipients: [{ status: "InsufficientBalance", statusCode: 405 }] } };
  await assert.rejects(sendSms({ username: "u", apiKey: "k", fetch: fakeFetch(201, refused, []) }, "254712345678", "x"), /InsufficientBalance/);
  await assert.rejects(sendSms({ username: "u", apiKey: "k", fetch: fakeFetch(401, "The supplied authentication is invalid", []) }, "254712345678", "x"), SmsError);
  await assert.rejects(sendSms({ username: "u", apiKey: "k", fetch: fakeFetch(201, { SMSMessageData: { Recipients: [] } }, []) }, "254712345678", "x"), SmsError);
});
