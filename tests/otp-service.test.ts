import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  emailContent, hashCode, mask, newCode, normaliseDestination, normalisePhone, OtpInputError, smsText,
} from "../supabase/functions/_shared/otp/core.ts";
import {
  africasTalking, brevo, httpGeneric, logSms, pingAfrica, pingReport, ProviderError, resend, sendWithFallback, verifyPingSignature,
} from "../supabase/functions/_shared/otp/providers.ts";
import { type OtpDeps, requestCode, verifyCode } from "../supabase/functions/_shared/otp/service.ts";

// Placeholder values only; no real keys.
const SECRET = "test-hash-secret-0123456789abcdefghij";
const envOf = (vars: Record<string, string>) => (k: string) => vars[k];

type Call = { url: string; init: RequestInit };
function fakeHttp(replies: (Response | Error)[]) {
  const calls: Call[] = [];
  const http = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const r = replies.shift();
    if (!r) throw new Error("unexpected request");
    if (r instanceof Error) throw r;
    return r;
  }) as typeof fetch;
  return { http, calls };
}
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

describe("sign-in code helpers", () => {
  test("phone numbers are accepted in local or international form and stored as 2547/2541", () => {
    assert.equal(normalisePhone("0712 345 678"), "254712345678");
    assert.equal(normalisePhone("+254 110 000 001"), "254110000001");
    assert.equal(normalisePhone("712345678"), "254712345678");
    assert.throws(() => normalisePhone("020 123 4567"), OtpInputError);
    assert.throws(() => normalisePhone("+44 7700 900123"), OtpInputError);
    assert.equal(normaliseDestination("email", "  Jane@Example.COM "), "jane@example.com");
    assert.throws(() => normaliseDestination("email", "not-an-email"), OtpInputError);
  });

  test("codes are 6 random digits and a biased byte is skipped", () => {
    assert.match(newCode(), /^\d{6}$/);
    // 250-255 would make 0-5 slightly more likely, so they are thrown away.
    const bytes = [255, 251, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
    assert.equal(newCode(6, (n) => new Uint8Array(bytes.splice(0, n))), "123456");
  });

  test("the stored hash depends on the secret, channel and destination, and a short secret is refused", async () => {
    const a = await hashCode(SECRET, "sms", "254712345678", "123456");
    assert.match(a, /^[0-9a-f]{64}$/);
    assert.notEqual(a, await hashCode(SECRET, "email", "254712345678", "123456"));
    assert.notEqual(a, await hashCode(SECRET, "sms", "254712345679", "123456"));
    assert.notEqual(a, await hashCode(`${SECRET}x`, "sms", "254712345678", "123456"));
    await assert.rejects(hashCode("short", "sms", "254712345678", "123456"));
  });

  test("the SMS is one short plain-text message and the email carries the code", () => {
    const text = smsText("123456", 5);
    assert.ok(text.length <= 70, "fits one SMS even if a phone switches to Unicode");
    assert.match(text, /^[\x20-\x7E]+$/, "GSM-7 friendly characters only");
    const mail = emailContent("123456", 5);
    assert.match(mail.subject, /123456/);
    assert.match(mail.html, /123456/);
    assert.equal(mask("sms", "254712345678"), "07•• ••• 678");
    assert.equal(mask("email", "jane@example.com"), "j•••@example.com");
  });
});

describe("SMS and email providers", () => {
  test("Ping Africa: Bearer token, +254 recipient, sender id, message id and credits", async () => {
    const { http, calls } = fakeHttp([reply(201, { success: true, message: { id: 991, status: "queued" }, credits_charged: 1 })]);
    const p = pingAfrica(envOf({ PING_AFRICA_API_TOKEN: "tok", PING_AFRICA_SENDER_ID: "TRANSITX" }), http);
    assert.deepEqual(await p.send("254712345678", "hi"), { messageId: "991", status: "accepted", cost: "1" });
    assert.equal(calls[0].url, "https://bulk.ping.africa/api/sms/send");
    assert.equal((calls[0].init.headers as Record<string, string>).Authorization, "Bearer tok");
    assert.deepEqual(JSON.parse(String(calls[0].init.body)), { recipient: "+254712345678", message: "hi", sender_id: "TRANSITX" });
  });

  test("Ping Africa: no credit or a server error can go to the fallback; a bad request cannot", async () => {
    const env = envOf({ PING_AFRICA_API_TOKEN: "tok" });
    const noCredit = await pingAfrica(env, fakeHttp([reply(402, { success: false })]).http).send("254712345678", "x").catch((e) => e);
    assert.ok(noCredit instanceof ProviderError && noCredit.retryable);
    const bad = await pingAfrica(env, fakeHttp([reply(422, { success: false })]).http).send("254712345678", "x").catch((e) => e);
    assert.ok(bad instanceof ProviderError && !bad.retryable);
    const missing = await pingAfrica(envOf({}), fakeHttp([]).http).send("254712345678", "x").catch((e) => e);
    assert.match(missing.message, /PING_AFRICA_API_TOKEN missing/);
  });

  test("Africa's Talking: form post with apiKey header; a refused recipient is an error", async () => {
    const env = envOf({ AT_USERNAME: "transitx", AT_API_KEY: "k" });
    const ok = fakeHttp([reply(201, { SMSMessageData: { Recipients: [{ statusCode: 101, status: "Success", messageId: "ATX1", cost: "KES 0.8000" }] } })]);
    assert.deepEqual(await africasTalking(env, ok.http).send("254712345678", "hi"), { messageId: "ATX1", status: "accepted", cost: "KES 0.8000" });
    assert.equal(ok.calls[0].url, "https://api.africastalking.com/version1/messaging");
    assert.equal(new URLSearchParams(String(ok.calls[0].init.body)).get("to"), "+254712345678");
    const refused = fakeHttp([reply(201, { SMSMessageData: { Recipients: [{ statusCode: 403, status: "InvalidPhoneNumber" }] } })]);
    await assert.rejects(africasTalking(env, refused.http).send("254712345678", "hi"), /InvalidPhoneNumber/);
  });

  test("any other company can be connected with secrets only, and the message is escaped safely", async () => {
    const env = envOf({
      SMS_HTTP_URL: "https://sms.example.com/send",
      SMS_HTTP_AUTH_HEADER: "X-Api-Key: abc",
      SMS_HTTP_BODY: '{"to":"{{to_plus}}","text":"{{message}}"}',
      SMS_HTTP_ID_FIELD: "data.id",
    });
    const { http, calls } = fakeHttp([reply(200, { data: { id: "g-7" } })]);
    assert.deepEqual(await httpGeneric(env, http).send("254712345678", 'say "hi"'), { messageId: "g-7", status: "accepted" });
    assert.equal((calls[0].init.headers as Record<string, string>)["X-Api-Key"], "abc");
    assert.deepEqual(JSON.parse(String(calls[0].init.body)), { to: "+254712345678", text: 'say "hi"' });
  });

  test("Resend and Brevo send the email with the configured sender", async () => {
    const r = fakeHttp([reply(200, { id: "re_1" })]);
    const content = emailContent("123456", 5);
    assert.equal((await resend(envOf({ RESEND_API_KEY: "k", OTP_EMAIL_FROM: "TransitX <codes@transitx.example>" }), r.http)
      .send("jane@example.com", content)).messageId, "re_1");
    assert.equal(JSON.parse(String(r.calls[0].init.body)).from, "TransitX <codes@transitx.example>");
    const b = fakeHttp([reply(201, { messageId: "<b1@brevo>" })]);
    await brevo(envOf({ BREVO_API_KEY: "k", OTP_EMAIL_FROM: "codes@transitx.example" }), b.http).send("jane@example.com", content);
    assert.deepEqual(JSON.parse(String(b.calls[0].init.body)).sender, { name: "TransitX", email: "codes@transitx.example" });
    assert.equal((b.calls[0].init.headers as Record<string, string>)["api-key"], "k");
  });

  test("the log provider works only when development mode is switched on, and never logs the full number", async () => {
    const lines: string[] = [];
    await assert.rejects(logSms(envOf({}), (l) => lines.push(l)).send("254712345678", "x"), /development only/);
    await logSms(envOf({ OTP_ALLOW_LOG_PROVIDER: "true" }), (l) => lines.push(l)).send("254712345678", "x");
    assert.equal(lines.length, 1);
    assert.ok(!lines[0].includes("254712345678"));
  });

  test("the fallback is tried only when the primary failed in a way another company could fix", async () => {
    const attempts: string[] = [];
    const ok = (name: string) => ({ name, send: async () => ({ status: "accepted" as const, messageId: name }) });
    const down = (name: string, retryable = true) => ({ name, send: async () => { throw new ProviderError(`${name} down`, retryable); } });
    const log = (a: { provider: string; ok: boolean }) => { attempts.push(`${a.provider}:${a.ok}`); };

    assert.equal((await sendWithFallback([ok("a"), ok("b")], "x", "m", log)).provider, "a");
    assert.deepEqual(attempts.splice(0), ["a:true"], "primary accepted: the fallback is not charged");

    assert.equal((await sendWithFallback([down("a"), ok("b")], "x", "m", log)).provider, "b");
    assert.deepEqual(attempts.splice(0), ["a:false", "b:true"]);

    assert.equal((await sendWithFallback([down("a", false), ok("b")], "x", "m", log)).ok, false);
    assert.deepEqual(attempts.splice(0), ["a:false"], "a bad request is not repeated elsewhere");
  });

  test("Ping Africa delivery reports are checked against the webhook secret and mapped to our statuses", async () => {
    const body = JSON.stringify({ event: "sms.delivered", data: { message_id: 991, status: "delivered" } });
    const { createHmac } = await import("node:crypto");
    const sig = `sha256=${createHmac("sha256", "whsec").update(body).digest("hex")}`;
    assert.equal(await verifyPingSignature("whsec", body, sig), true);
    assert.equal(await verifyPingSignature("other", body, sig), false);
    assert.equal(await verifyPingSignature("whsec", `${body} `, sig), false);
    assert.equal(await verifyPingSignature("whsec", body, null), false);
    assert.deepEqual(pingReport(JSON.parse(body)), { messageId: "991", status: "delivered" });
    assert.equal(pingReport({ event: "sms.failed", data: { message_id: "7" } })?.status, "undelivered");
    assert.equal(pingReport({ event: "balance.low", data: {} }), null);
  });
});

describe("request and verify", () => {
  type Rpc = { fn: string; args: Record<string, unknown> };
  function deps(opts: {
    begin?: Record<string, unknown>; check?: Record<string, unknown>; http?: typeof fetch;
    settings?: Partial<{ sms_primary: string; sms_fallback: string | null; email_provider: string }>;
    existingUser?: string | null;
  } = {}) {
    const rpcs: Rpc[] = [];
    const created: string[] = [];
    const d: OtpDeps = {
      env: envOf({ OTP_HASH_SECRET: SECRET, PING_AFRICA_API_TOKEN: "tok", AT_USERNAME: "u", AT_API_KEY: "k", RESEND_API_KEY: "k", OTP_EMAIL_FROM: "codes@t.example" }),
      http: opts.http,
      settings: async () => ({ sms_primary: "ping_africa", sms_fallback: null, email_provider: "resend", code_ttl_seconds: 300, ...opts.settings }),
      rpc: async <T>(fn: string, args: Record<string, unknown>) => {
        rpcs.push({ fn, args });
        if (fn === "otp_begin") return [opts.begin ?? { ok: true, challenge_id: "c1", reason: null, retry_after_seconds: 60, expires_in_seconds: 300 }] as T;
        if (fn === "otp_check") return [opts.check ?? { outcome: "verified", attempts_left: 0 }] as T;
        return undefined as T;
      },
      findOrCreateUser: async (channel, destination) => {
        created.push(`${channel}:${destination}`);
        return opts.existingUser ?? "user-1";
      },
      createSession: async (userId) => ({ access_token: `at-${userId}`, refresh_token: "rt", expires_in: 3600 }),
    };
    return { d, rpcs, created };
  }

  test("an email code is sent through the email provider and only its hash reaches the database", async () => {
    const { http, calls } = fakeHttp([reply(200, { id: "re_1" })]);
    const { d, rpcs } = deps({ http });
    const r = await requestCode(d, { channel: "email", destination: "Jane@Example.com" }, "10.0.0.1");
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { ok: true, channel: "email", sent_to: "j•••@example.com", expires_in: 300, resend_in: 60 });
    assert.equal(calls[0].url, "https://api.resend.com/emails");
    const code = JSON.parse(String(calls[0].init.body)).subject.slice(0, 6);
    const begin = rpcs.find((x) => x.fn === "otp_begin")!;
    assert.equal(begin.args.p_destination, "jane@example.com");
    assert.equal(begin.args.p_code_hash, await hashCode(SECRET, "email", "jane@example.com", code));
    assert.ok(!JSON.stringify(rpcs).includes(code), "the code itself is never stored");
    assert.deepEqual(rpcs.find((x) => x.fn === "otp_record_delivery")!.args.p_provider, "resend");
  });

  test("a refused request sends nothing and explains the wait", async () => {
    const { http, calls } = fakeHttp([]);
    const { d } = deps({ http, begin: { ok: false, challenge_id: null, reason: "too_soon", retry_after_seconds: 42, expires_in_seconds: 0 } });
    const r = await requestCode(d, { channel: "sms", destination: "0712345678" }, null);
    assert.equal(r.status, 429);
    assert.equal(r.body.retry_after, 42);
    assert.match(String(r.body.error), /42 seconds/);
    assert.equal(calls.length, 0);
  });

  test("when the primary SMS company fails, the fallback sends it and both tries are logged", async () => {
    const { http, calls } = fakeHttp([reply(500, {}), reply(201, { SMSMessageData: { Recipients: [{ statusCode: 101, messageId: "ATX9" }] } })]);
    const { d, rpcs } = deps({ http, settings: { sms_fallback: "africastalking" } });
    const r = await requestCode(d, { channel: "sms", destination: "0712345678" }, null);
    assert.equal(r.status, 200);
    assert.equal(calls.length, 2);
    assert.deepEqual(rpcs.filter((x) => x.fn === "otp_record_delivery").map((x) => [x.args.p_provider, x.args.p_status]),
      [["ping_africa", "failed"], ["africastalking", "accepted"]]);
  });

  test("when every provider fails the person is told and offered the other channel", async () => {
    const { d } = deps({ http: fakeHttp([reply(503, {})]).http });
    const r = await requestCode(d, { channel: "sms", destination: "0712345678" }, null);
    assert.equal(r.status, 502);
    assert.match(String(r.body.error), /use email instead/);
  });

  test("bad input is refused before anything else happens", async () => {
    const { d, rpcs } = deps();
    assert.equal((await requestCode(d, { channel: "fax", destination: "x" }, null)).status, 400);
    assert.equal((await requestCode(d, { channel: "sms", destination: "020 1234567" }, null)).status, 400);
    assert.equal((await verifyCode(d, { channel: "sms", destination: "0712345678", code: "12345" }, null)).status, 400);
    assert.equal(rpcs.length, 0);
  });

  test("a right code signs the person in to the account for that phone; wrong, locked and expired codes do not", async () => {
    const ok = deps();
    const r = await verifyCode(ok.d, { channel: "sms", destination: "+254 712 345 678", code: "123456" }, null);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { ok: true, session: { access_token: "at-user-1", refresh_token: "rt", expires_in: 3600 } });
    assert.deepEqual(ok.created, ["sms:254712345678"]);
    assert.equal(ok.rpcs[0].args.p_code_hash, await hashCode(SECRET, "sms", "254712345678", "123456"));

    const wrong = deps({ check: { outcome: "wrong_code", attempts_left: 1 } });
    const w = await verifyCode(wrong.d, { channel: "sms", destination: "0712345678", code: "000000" }, null);
    assert.equal(w.status, 401);
    assert.match(String(w.body.error), /1 try left/);
    assert.deepEqual(wrong.created, [], "no account is touched on a wrong code");

    assert.equal((await verifyCode(deps({ check: { outcome: "locked", attempts_left: 0 } }).d,
      { channel: "sms", destination: "0712345678", code: "000000" }, null)).status, 429);
    assert.equal((await verifyCode(deps({ check: { outcome: "expired", attempts_left: 0 } }).d,
      { channel: "sms", destination: "0712345678", code: "000000" }, null)).status, 410);
  });
});
