// POST /functions/v1/push-send   { outbox_id }   (or {} to retry what is still waiting)
// Sends a queued notification as an Expo push to each of the person's phones.
//
// Deploy with JWT verification off: `supabase functions deploy push-send --no-verify-jwt`.
// The database calls it with nothing but a queued row's id. Each row is claimed once, so calling it
// again (by anyone) sends nothing new; it never reads text or tokens from the request.

import { createClient } from "jsr:@supabase/supabase-js@2";
import { expoMessages, type Lang, type Notice } from "../_shared/push/text.ts";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
});
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function sendOne(outboxId: string): Promise<string> {
  // Claim the row: only the first call for it goes on.
  const { data: claimed, error } = await admin.from("push_outbox")
    .update({ claimed_at: new Date().toISOString() })
    .eq("id", outboxId).is("claimed_at", null)
    .select("id, notification_id, user_id").maybeSingle();
  if (error) throw new Error(error.message);
  if (!claimed) return "already handled";

  const [{ data: n }, { data: tokens }, { data: profile }] = await Promise.all([
    admin.from("notifications").select("id, kind, data, ride_id, booking_id, journey_id").eq("id", claimed.notification_id).maybeSingle(),
    admin.from("push_tokens").select("token").eq("user_id", claimed.user_id),
    admin.from("profiles").select("preferred_language").eq("id", claimed.user_id).maybeSingle(),
  ]);
  const lang: Lang = profile?.preferred_language === "sw" ? "sw" : "en";
  const messages = n ? expoMessages(n as Notice, lang, (tokens ?? []).map((t) => t.token as string)) : [];
  if (messages.length === 0) {
    await admin.from("push_outbox").update({ sent_at: new Date().toISOString(), result: { skipped: true } }).eq("id", claimed.id);
    return "nothing to send";
  }

  const res = await fetch("https://exp.host/--/api/v2/push/send", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(messages),
  });
  const reply = await res.json().catch(() => ({}));
  const tickets: { status?: string; details?: { error?: string } }[] = Array.isArray(reply?.data) ? reply.data : [];
  // Phones that uninstalled the app or reset their token: forget them.
  const gone = messages.filter((_, i) => tickets[i]?.details?.error === "DeviceNotRegistered").map((m) => m.to);
  if (gone.length) await admin.from("push_tokens").delete().in("token", gone);
  await admin.from("push_outbox").update({
    sent_at: res.ok ? new Date().toISOString() : null,
    ...(res.ok ? {} : { claimed_at: null }), // a failed call can be retried
    result: { http: res.status, tickets },
  }).eq("id", claimed.id);
  return res.ok ? "sent" : `expo ${res.status}`;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(405, { error: "Method not allowed" });
  const body = await req.json().catch(() => ({}));
  try {
    if (typeof body?.outbox_id === "string") {
      if (!UUID.test(body.outbox_id)) return json(400, { error: "Invalid id" });
      return json(200, { result: await sendOne(body.outbox_id) });
    }
    // Retry anything from the last 15 minutes that never went out.
    const since = new Date(Date.now() - 15 * 60_000).toISOString();
    const { data } = await admin.from("push_outbox").select("id").is("claimed_at", null).gte("created_at", since).limit(50);
    const results = [];
    for (const row of data ?? []) results.push(await sendOne(row.id as string));
    return json(200, { results });
  } catch (e) {
    console.error("push-send failed:", (e as Error).message);
    return json(500, { error: "Push failed" });
  }
});
