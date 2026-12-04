// Sends SMS through Africa's Talking (https://developers.africastalking.com/docs/sms/sending).

export interface AfricasTalkingConfig {
  username: string; // "sandbox" for the Africa's Talking sandbox
  apiKey: string;
  senderId?: string; // registered alphanumeric sender ID or short code; omit to use the default
  fetch?: typeof fetch;
}

export class SmsError extends Error {}

export function atEndpoint(username: string): string {
  return username === "sandbox"
    ? "https://api.sandbox.africastalking.com/version1/messaging"
    : "https://api.africastalking.com/version1/messaging";
}

/** Supabase gives phones without "+", e.g. 254712345678. Africa's Talking wants +254712345678. */
export function toE164(phone: string): string {
  const digits = phone.replace(/[^\d]/g, "");
  if (!digits) throw new SmsError("No phone number");
  if (digits.startsWith("0") && digits.length === 10) return `+254${digits.slice(1)}`;
  return `+${digits}`;
}

export function otpMessage(otp: string): string {
  return `Your TransitX code is ${otp}. It expires in a few minutes. Never share it with anyone.`;
}

/** Sends one SMS and throws SmsError unless Africa's Talking accepted it. */
export async function sendSms(cfg: AfricasTalkingConfig, phone: string, message: string): Promise<void> {
  const body = new URLSearchParams({ username: cfg.username, to: toE164(phone), message });
  if (cfg.senderId) body.set("from", cfg.senderId);
  const res = await (cfg.fetch ?? fetch)(atEndpoint(cfg.username), {
    method: "POST",
    headers: {
      apiKey: cfg.apiKey,
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: body.toString(),
  });
  const text = await res.text();
  if (!res.ok) throw new SmsError(`Africa's Talking HTTP ${res.status}`);
  let data: { SMSMessageData?: { Message?: string; Recipients?: { status?: string; statusCode?: number }[] } };
  try {
    data = JSON.parse(text);
  } catch {
    throw new SmsError("Africa's Talking sent an unreadable reply");
  }
  const r = data.SMSMessageData?.Recipients?.[0];
  // 100 Processed, 101 Sent, 102 Queued count as accepted.
  if (!r || ![100, 101, 102].includes(r.statusCode ?? -1)) {
    throw new SmsError(`SMS not sent: ${r?.status ?? data.SMSMessageData?.Message ?? "no recipient"}`);
  }
}
