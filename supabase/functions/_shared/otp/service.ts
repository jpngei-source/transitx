// The sign-in code flow, independent of Deno and of any provider, so it can be tested with fakes.
//   requestCode: check limits, make a code, store only its hash, send it (with fallback), log the delivery
//   verifyCode:  check the code (attempts, expiry, lock), then sign the person in to their Supabase account

import {
  type Channel, OtpInputError, emailContent, hashCode, mask, newCode, normaliseDestination, refusalMessage, smsText,
} from "./core.ts";
import { type Attempt, emailProvider, ProviderError, sendWithFallback, smsProvider } from "./providers.ts";

export type Settings = { sms_primary: string; sms_fallback: string | null; email_provider: string; code_ttl_seconds: number };
export type Session = { access_token: string; refresh_token: string; expires_in: number; expires_at?: number };

export interface OtpDeps {
  env: (key: string) => string | undefined;
  http?: typeof fetch;
  settings(): Promise<Settings>;
  rpc<T>(fn: string, args: Record<string, unknown>): Promise<T>;
  /** Finds the account for a verified phone (2547...) or email, creating it on first sign-in. */
  findOrCreateUser(channel: Channel, destination: string): Promise<string>;
  /** Signs that account in and returns a session for the app. */
  createSession(userId: string, channel: Channel, destination: string): Promise<Session>;
}

export type Reply = { status: number; body: Record<string, unknown> };

const fail = (status: number, error: string, extra: Record<string, unknown> = {}): Reply => ({ status, body: { error, ...extra } });

function readInput(body: unknown): { channel: Channel; destination: string } {
  const b = (body ?? {}) as { channel?: unknown; destination?: unknown };
  if (b.channel !== "sms" && b.channel !== "email") throw new OtpInputError("Choose email or SMS.");
  if (typeof b.destination !== "string") throw new OtpInputError("Enter where to send the code.");
  return { channel: b.channel, destination: normaliseDestination(b.channel, b.destination) };
}

export async function requestCode(deps: OtpDeps, body: unknown, ip: string | null): Promise<Reply> {
  let input: { channel: Channel; destination: string };
  try {
    input = readInput(body);
  } catch (e) {
    if (e instanceof OtpInputError) return fail(400, e.message);
    throw e;
  }
  const { channel, destination } = input;
  const secret = deps.env("OTP_HASH_SECRET") ?? "";
  const settings = await deps.settings();
  const code = newCode(6);
  const hash = await hashCode(secret, channel, destination, code);

  const [started] = await deps.rpc<{ ok: boolean; challenge_id: string; reason: string | null; retry_after_seconds: number; expires_in_seconds: number }[]>(
    "otp_begin", { p_channel: channel, p_destination: destination, p_code_hash: hash, p_ip: ip });
  if (!started?.ok) {
    return fail(429, refusalMessage(started?.reason ?? "", started?.retry_after_seconds ?? 60), {
      reason: started?.reason, retry_after: started?.retry_after_seconds ?? 60,
    });
  }

  const minutes = Math.round(started.expires_in_seconds / 60);
  const record = (a: Attempt) =>
    deps.rpc("otp_record_delivery", {
      p_challenge: started.challenge_id, p_channel: channel, p_provider: a.provider, p_try: a.tryNumber,
      p_status: a.ok ? a.result!.status : "failed", p_message_id: a.result?.messageId ?? null,
      p_cost: a.result?.cost ?? null, p_error: a.error ?? null,
    }).then(() => undefined);

  let outcome: Attempt;
  if (channel === "sms") {
    const names = [settings.sms_primary, settings.sms_fallback].filter((n): n is string => !!n);
    const providers = names.map((n) => smsProvider(n, deps.env, deps.http));
    outcome = await sendWithFallback(providers, destination, smsText(code, minutes), record);
  } else {
    const provider = emailProvider(settings.email_provider, deps.env, deps.http);
    outcome = await sendWithFallback([provider], destination, emailContent(code, minutes), record);
  }
  if (!outcome.ok) {
    return fail(502, channel === "sms"
      ? "We couldn't send the SMS just now. Try again in a minute, or use email instead."
      : "We couldn't send the email just now. Try again in a minute, or use SMS instead.", { retry_after: started.retry_after_seconds });
  }
  return {
    status: 200,
    body: { ok: true, channel, sent_to: mask(channel, destination), expires_in: started.expires_in_seconds, resend_in: started.retry_after_seconds },
  };
}

export async function verifyCode(deps: OtpDeps, body: unknown, ip: string | null): Promise<Reply> {
  let input: { channel: Channel; destination: string };
  try {
    input = readInput(body);
  } catch (e) {
    if (e instanceof OtpInputError) return fail(400, e.message);
    throw e;
  }
  const code = (body as { code?: unknown }).code;
  if (typeof code !== "string" || !/^\d{6}$/.test(code)) return fail(400, "Enter the 6-digit code.");
  const { channel, destination } = input;
  const hash = await hashCode(deps.env("OTP_HASH_SECRET") ?? "", channel, destination, code);
  const [checked] = await deps.rpc<{ outcome: string; attempts_left: number }[]>(
    "otp_check", { p_channel: channel, p_destination: destination, p_code_hash: hash, p_ip: ip });

  switch (checked?.outcome) {
    case "verified": {
      const userId = await deps.findOrCreateUser(channel, destination);
      const session = await deps.createSession(userId, channel, destination);
      return { status: 200, body: { ok: true, session } };
    }
    case "wrong_code":
      return fail(401, checked.attempts_left === 1
        ? "That code isn't right. You have 1 try left."
        : `That code isn't right. You have ${checked.attempts_left} tries left.`, { attempts_left: checked.attempts_left });
    case "locked":
      return fail(429, "Too many wrong codes. Wait a while, then ask for a new code.", { reason: "locked" });
    case "expired":
      return fail(410, "This code has expired. Ask for a new one.", { reason: "expired" });
    default:
      return fail(400, "Ask for a new code first.", { reason: "no_code" });
  }
}

export { ProviderError };
