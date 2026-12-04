// Sign-in code helpers shared by the otp-request and otp-verify functions (and the tests).
// Nothing here knows which SMS or email company is used.

export type Channel = "sms" | "email";

export class OtpInputError extends Error {}

/** Kenyan mobile numbers in the form Supabase Auth stores them: 2547XXXXXXXX or 2541XXXXXXXX. */
export function normalisePhone(input: string): string {
  const digits = input.replace(/[^\d]/g, "");
  let n = digits;
  if (/^0[17]\d{8}$/.test(digits)) n = `254${digits.slice(1)}`;
  else if (/^[17]\d{8}$/.test(digits)) n = `254${digits}`;
  if (!/^254[17]\d{8}$/.test(n)) throw new OtpInputError("Enter a Kenyan mobile number, like 0712 345 678.");
  return n;
}

export function normaliseEmail(input: string): string {
  const e = input.trim().toLowerCase();
  if (e.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e)) throw new OtpInputError("Enter a valid email address.");
  return e;
}

export function normaliseDestination(channel: Channel, input: string): string {
  if (channel === "sms") return normalisePhone(input);
  if (channel === "email") return normaliseEmail(input);
  throw new OtpInputError("Choose email or SMS.");
}

/** A uniformly random numeric code (rejection sampling, so no digit is more likely than another). */
export function newCode(length = 6, random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  let out = "";
  while (out.length < length) {
    for (const b of random(length * 2)) {
      if (b < 250 && out.length < length) out += String(b % 10);
    }
  }
  return out;
}

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** HMAC of the code bound to its channel and destination; only this is stored. */
export async function hashCode(secret: string, channel: Channel, destination: string, code: string): Promise<string> {
  if (!secret || secret.length < 32) throw new Error("OTP_HASH_SECRET must be at least 32 characters");
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return toHex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${channel}:${destination}:${code}`)));
}

/** One short GSM-7 message (well under 160 characters), so each code costs a single SMS. */
export function smsText(code: string, minutes: number): string {
  return `TransitX code: ${code}. Valid ${minutes} min. Never share it.`;
}

export function emailContent(code: string, minutes: number): { subject: string; text: string; html: string } {
  return {
    subject: `${code} is your TransitX code`,
    text: `Your TransitX sign-in code is ${code}.\n\nIt expires in ${minutes} minutes. Never share it with anyone. If you didn't ask for it, ignore this email.`,
    html: `<div style="font-family:Arial,Helvetica,sans-serif;max-width:420px;margin:0 auto;padding:24px;color:#0F1729">
<p style="font-size:18px;font-weight:700;color:#0B5FFF;margin:0 0 16px">TransitX</p>
<p style="margin:0 0 8px">Your sign-in code is</p>
<p style="font-size:32px;font-weight:700;letter-spacing:6px;margin:0 0 16px">${code}</p>
<p style="margin:0 0 8px;color:#4A5568">It expires in ${minutes} minutes. Never share it with anyone.</p>
<p style="margin:0;color:#718096;font-size:13px">If you didn't ask for this code, you can ignore this email.</p></div>`,
  };
}

/** Shows enough of a destination to recognise it, e.g. 07•• ••• 678 or j•••@gmail.com. */
export function mask(channel: Channel, destination: string): string {
  if (channel === "sms") return `0${destination.slice(3, 4)}•• ••• ${destination.slice(-3)}`;
  const [user, domain] = destination.split("@");
  return `${user.slice(0, 1)}•••@${domain}`;
}

/** What the app shows when a code can't be sent; reasons come from otp_begin. */
export function refusalMessage(reason: string, retryAfter: number): string {
  const mins = Math.max(1, Math.ceil(retryAfter / 60));
  switch (reason) {
    case "too_soon": return `Please wait ${retryAfter} seconds before asking for another code.`;
    case "locked": return `Too many wrong codes. Try again in ${mins} minutes.`;
    case "hourly_limit": return "You've asked for several codes this hour. Try again later, or use email instead.";
    case "daily_limit": return "You've reached today's limit for codes. Try again tomorrow, or use email instead.";
    case "ip_limit": return "Too many codes were requested from this network. Try again later.";
    case "not_allowed": return "SMS codes go only to Kenyan mobile numbers. Use email instead.";
    case "channel_off": return "This way of receiving codes is switched off for now. Try the other one.";
    default: return "We couldn't send a code. Please try again.";
  }
}
