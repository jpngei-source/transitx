// SMS and email providers behind one small interface. The provider in use is chosen by name in
// otp_settings (changed from the admin site); each provider reads its own keys from Edge Function
// secrets. Adding a company means adding one adapter here; nothing else in sign-in changes.

export type SmsProviderName = "ping_africa" | "africastalking" | "http_generic" | "log";
export type EmailProviderName = "resend" | "brevo" | "log";

export type SendResult = { messageId?: string; status: "accepted" | "sent"; cost?: string };

export class ProviderError extends Error {
  /** retryable: worth trying the fallback provider (network trouble, 5xx, rate limits, no credit). */
  readonly retryable: boolean;
  constructor(message: string, retryable = true) {
    super(message);
    this.retryable = retryable;
  }
}

export interface SmsProvider {
  name: SmsProviderName;
  /** to: digits with country code, e.g. 254712345678. */
  send(to: string, text: string): Promise<SendResult>;
}

export interface EmailProvider {
  name: EmailProviderName;
  send(to: string, content: { subject: string; text: string; html: string }): Promise<SendResult>;
}

type Env = (key: string) => string | undefined;
type Fetch = typeof fetch;

const need = (env: Env, key: string, provider: string): string => {
  const v = env(key);
  if (!v) throw new ProviderError(`${provider} is not configured (${key} missing)`, true);
  return v;
};

async function readJson(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { raw: text.slice(0, 200) };
  }
}

const httpFailure = (provider: string, status: number) =>
  new ProviderError(`${provider} HTTP ${status}`, status >= 500 || status === 429 || status === 402 || status === 401 || status === 403);

// ---------------------------------------------------------------------------
// SMS
// ---------------------------------------------------------------------------

/** Ping Africa (https://bulk.ping.africa/docs/api): POST /sms/send, Bearer token, reply 201. */
export function pingAfrica(env: Env, http: Fetch = fetch): SmsProvider {
  return {
    name: "ping_africa",
    async send(to, text) {
      const token = need(env, "PING_AFRICA_API_TOKEN", "Ping Africa");
      const body: Record<string, string> = { recipient: `+${to}`, message: text };
      const sender = env("PING_AFRICA_SENDER_ID");
      if (sender) body.sender_id = sender;
      const res = await http("https://bulk.ping.africa/api/sms/send", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(body),
      });
      const data = await readJson(res);
      if (!res.ok) throw httpFailure("Ping Africa", res.status);
      const message = data.message as { id?: string; status?: string } | undefined;
      if (data.success === false || !message?.id) throw new ProviderError("Ping Africa did not accept the message");
      return { messageId: String(message.id), status: "accepted", cost: data.credits_charged != null ? String(data.credits_charged) : undefined };
    },
  };
}

/** Africa's Talking (https://developers.africastalking.com/docs/sms/sending). */
export function africasTalking(env: Env, http: Fetch = fetch): SmsProvider {
  return {
    name: "africastalking",
    async send(to, text) {
      const username = need(env, "AT_USERNAME", "Africa's Talking");
      const apiKey = need(env, "AT_API_KEY", "Africa's Talking");
      const form = new URLSearchParams({ username, to: `+${to}`, message: text });
      const sender = env("AT_SENDER_ID");
      if (sender) form.set("from", sender);
      const url = username === "sandbox"
        ? "https://api.sandbox.africastalking.com/version1/messaging"
        : "https://api.africastalking.com/version1/messaging";
      const res = await http(url, {
        method: "POST",
        headers: { apiKey, Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
        body: form.toString(),
      });
      const data = await readJson(res);
      if (!res.ok) throw httpFailure("Africa's Talking", res.status);
      const r = (data.SMSMessageData as { Recipients?: { statusCode?: number; status?: string; messageId?: string; cost?: string }[] } | undefined)
        ?.Recipients?.[0];
      // 100 Processed, 101 Sent, 102 Queued count as accepted.
      if (!r || ![100, 101, 102].includes(r.statusCode ?? -1)) {
        throw new ProviderError(`Africa's Talking refused: ${r?.status ?? "no recipient"}`, r?.statusCode === 405 || r?.statusCode === 500);
      }
      return { messageId: r.messageId, status: "accepted", cost: r.cost };
    },
  };
}

/**
 * Any SMS company with a JSON HTTP API, set up with secrets only:
 *   SMS_HTTP_URL           the send endpoint
 *   SMS_HTTP_AUTH_HEADER   e.g. "Authorization: Bearer abc" or "apikey: abc"
 *   SMS_HTTP_BODY          JSON with {{to}} (2547...), {{to_plus}} (+2547...) and {{message}} placeholders
 *   SMS_HTTP_ID_FIELD      optional dotted path to the message id in the reply, e.g. "data.id"
 */
export function httpGeneric(env: Env, http: Fetch = fetch): SmsProvider {
  return {
    name: "http_generic",
    async send(to, text) {
      const url = need(env, "SMS_HTTP_URL", "Generic SMS");
      const template = need(env, "SMS_HTTP_BODY", "Generic SMS");
      const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "application/json" };
      const auth = env("SMS_HTTP_AUTH_HEADER");
      if (auth) {
        const i = auth.indexOf(":");
        if (i < 1) throw new ProviderError("SMS_HTTP_AUTH_HEADER must look like 'Header-Name: value'", false);
        headers[auth.slice(0, i).trim()] = auth.slice(i + 1).trim();
      }
      // Placeholders are filled with JSON-escaped text, so a message can't break the body.
      const esc = (s: string) => JSON.stringify(s).slice(1, -1);
      const body = template.replaceAll("{{to}}", esc(to)).replaceAll("{{to_plus}}", esc(`+${to}`)).replaceAll("{{message}}", esc(text));
      try {
        JSON.parse(body);
      } catch {
        throw new ProviderError("SMS_HTTP_BODY is not valid JSON", false);
      }
      const res = await http(url, { method: "POST", headers, body });
      const data = await readJson(res);
      if (!res.ok) throw httpFailure("Generic SMS", res.status);
      if (data.success === false) throw new ProviderError("Generic SMS provider refused the message");
      const path = env("SMS_HTTP_ID_FIELD");
      const id = path ? path.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], data) : undefined;
      return { messageId: id != null ? String(id) : undefined, status: "accepted" };
    },
  };
}

/** Development only: writes a masked line to the function log and sends nothing. */
export function logSms(env: Env, log: (line: string) => void = console.log): SmsProvider {
  return {
    name: "log",
    async send(to, text) {
      if (env("OTP_ALLOW_LOG_PROVIDER") !== "true") throw new ProviderError("The log provider is for development only", false);
      log(`[otp:log] SMS to …${to.slice(-3)}: ${text}`);
      return { status: "sent", messageId: `log-${Date.now()}` };
    },
  };
}

export function smsProvider(name: string, env: Env, http: Fetch = fetch): SmsProvider {
  switch (name) {
    case "ping_africa": return pingAfrica(env, http);
    case "africastalking": return africasTalking(env, http);
    case "http_generic": return httpGeneric(env, http);
    case "log": return logSms(env);
    default: throw new ProviderError(`Unknown SMS provider ${name}`, false);
  }
}

// ---------------------------------------------------------------------------
// Email
// ---------------------------------------------------------------------------

/** "TransitX <codes@example.com>" → name and address. */
function sender(env: Env): { name: string; email: string; formatted: string } {
  const from = need(env, "OTP_EMAIL_FROM", "Email");
  const m = from.match(/^\s*(.*?)\s*<([^>]+)>\s*$/);
  return m ? { name: m[1] || "TransitX", email: m[2], formatted: from } : { name: "TransitX", email: from.trim(), formatted: `TransitX <${from.trim()}>` };
}

/** Resend (https://resend.com/docs/api-reference/emails/send-email). */
export function resend(env: Env, http: Fetch = fetch): EmailProvider {
  return {
    name: "resend",
    async send(to, c) {
      const key = need(env, "RESEND_API_KEY", "Resend");
      const res = await http("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from: sender(env).formatted, to: [to], subject: c.subject, text: c.text, html: c.html }),
      });
      const data = await readJson(res);
      if (!res.ok) throw httpFailure("Resend", res.status);
      return { messageId: data.id ? String(data.id) : undefined, status: "accepted" };
    },
  };
}

/** Brevo (https://developers.brevo.com/reference/sendtransacemail). */
export function brevo(env: Env, http: Fetch = fetch): EmailProvider {
  return {
    name: "brevo",
    async send(to, c) {
      const key = need(env, "BREVO_API_KEY", "Brevo");
      const s = sender(env);
      const res = await http("https://api.brevo.com/v3/smtp/email", {
        method: "POST",
        headers: { "api-key": key, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ sender: { name: s.name, email: s.email }, to: [{ email: to }], subject: c.subject, textContent: c.text, htmlContent: c.html }),
      });
      const data = await readJson(res);
      if (!res.ok) throw httpFailure("Brevo", res.status);
      return { messageId: data.messageId ? String(data.messageId) : undefined, status: "accepted" };
    },
  };
}

export function logEmail(env: Env, log: (line: string) => void = console.log): EmailProvider {
  return {
    name: "log",
    async send(to, c) {
      if (env("OTP_ALLOW_LOG_PROVIDER") !== "true") throw new ProviderError("The log provider is for development only", false);
      log(`[otp:log] Email to ${to.slice(0, 1)}•••@${to.split("@")[1]}: ${c.subject}`);
      return { status: "sent", messageId: `log-${Date.now()}` };
    },
  };
}

export function emailProvider(name: string, env: Env, http: Fetch = fetch): EmailProvider {
  switch (name) {
    case "resend": return resend(env, http);
    case "brevo": return brevo(env, http);
    case "log": return logEmail(env);
    default: throw new ProviderError(`Unknown email provider ${name}`, false);
  }
}

// ---------------------------------------------------------------------------
// Sending with a fallback
// ---------------------------------------------------------------------------

export type Attempt = { provider: string; tryNumber: number; ok: boolean; result?: SendResult; error?: string };

/**
 * Sends through the primary provider, and only if that fails in a way another company could fix,
 * through the fallback. A message is never sent twice when the first provider accepted it, so a
 * fallback never doubles the cost.
 */
export async function sendWithFallback<T>(
  providers: { name: string; send: (to: string, content: T) => Promise<SendResult> }[],
  to: string,
  content: T,
  onAttempt: (a: Attempt) => Promise<void> | void,
): Promise<Attempt> {
  let last: Attempt | null = null;
  for (let i = 0; i < providers.length; i++) {
    const p = providers[i];
    try {
      const result = await p.send(to, content);
      last = { provider: p.name, tryNumber: i + 1, ok: true, result };
      await onAttempt(last);
      return last;
    } catch (e) {
      const err = e instanceof ProviderError ? e : new ProviderError((e as Error).message ?? "send failed");
      last = { provider: p.name, tryNumber: i + 1, ok: false, error: err.message };
      await onAttempt(last);
      if (!err.retryable) break;
    }
  }
  return last ?? { provider: "none", tryNumber: 0, ok: false, error: "No provider configured" };
}

// ---------------------------------------------------------------------------
// Delivery reports
// ---------------------------------------------------------------------------

/** Ping Africa signs webhooks with X-Webhook-Signature: sha256=<hex HMAC-SHA256 of the raw body>. */
export async function verifyPingSignature(secret: string, body: string, header: string | null): Promise<boolean> {
  if (!header?.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  const expected = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const given = header.slice("sha256=".length).toLowerCase();
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

/** Maps a Ping Africa webhook event to our delivery status, or null for events we don't track. */
export function pingReport(payload: unknown): { messageId: string; status: "sent" | "delivered" | "undelivered" } | null {
  const p = payload as { event?: string; data?: { message_id?: string | number } };
  const id = p?.data?.message_id;
  if (id == null) return null;
  const status = p.event === "sms.delivered" ? "delivered" : p.event === "sms.failed" ? "undelivered" : p.event === "sms.sent" ? "sent" : null;
  return status ? { messageId: String(id), status } : null;
}
