// Verifies Supabase Auth hook requests, which are signed with the Standard Webhooks scheme:
//   signed content = `${webhook-id}.${webhook-timestamp}.${body}`
//   signature      = base64(HMAC-SHA256(secret, signed content)), sent as "v1,<signature>"
// The secret Supabase shows for the hook looks like "v1,whsec_<base64>".

export class WebhookError extends Error {}

const TOLERANCE_SECONDS = 5 * 60;

function secretBytes(secret: string): Uint8Array {
  const raw = secret.replace(/^v1,/, "").replace(/^whsec_/, "");
  const bin = atob(raw);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function toBase64(bytes: ArrayBuffer): string {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s);
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function signWebhook(secret: string, id: string, timestamp: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", secretBytes(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${timestamp}.${body}`));
  return `v1,${toBase64(sig)}`;
}

/** Throws WebhookError unless the request was signed with the secret and is recent. */
export async function verifyWebhook(
  secret: string,
  headers: { id: string | null; timestamp: string | null; signature: string | null },
  body: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<void> {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature) throw new WebhookError("Missing webhook headers");
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(nowSeconds - ts) > TOLERANCE_SECONDS) throw new WebhookError("Stale webhook");
  const expected = await signWebhook(secret, id, timestamp, body);
  // The header may carry several space-separated signatures (during secret rotation).
  const ok = signature.split(" ").some((s) => sameText(s, expected));
  if (!ok) throw new WebhookError("Bad webhook signature");
}
