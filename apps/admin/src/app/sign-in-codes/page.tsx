"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { formatDateTime } from "@/lib/format";
import { useAdmin } from "@/components/AdminGate";

type Settings = {
  sms_primary: string; sms_fallback: string | null; email_provider: string; sms_enabled: boolean; email_enabled: boolean;
  code_ttl_seconds: number; resend_after_seconds: number; max_sends_per_hour: number; max_sends_per_day: number;
  max_attempts: number; lock_minutes: number; updated_at: string;
};
type Summary = { channel: string; provider: string; sent: number; failed: number; delivered: number; undelivered: number };
type Delivery = { id: string; channel: string; provider: string; try_number: number; status: string; cost: string | null; error: string | null; created_at: string };

const SMS_PROVIDERS: Record<string, string> = {
  ping_africa: "Ping Africa",
  africastalking: "Africa's Talking",
  http_generic: "Other provider (set up with secrets)",
  log: "Development only: write to the log, send nothing",
};
const EMAIL_PROVIDERS: Record<string, string> = {
  brevo: "Brevo",
  resend: "Resend",
  log: "Development only: write to the log, send nothing",
};
const STATUS_LABELS: Record<string, { label: string; tone: string }> = {
  accepted: { label: "Accepted", tone: "" },
  sent: { label: "Sent", tone: "" },
  delivered: { label: "Delivered", tone: "success" },
  undelivered: { label: "Not delivered", tone: "warning" },
  failed: { label: "Failed", tone: "warning" },
};
const providerName = (p: string) => SMS_PROVIDERS[p] ?? EMAIL_PROVIDERS[p] ?? p;

type Draft = {
  smsPrimary: string; smsFallback: string; emailProvider: string; smsEnabled: boolean; emailEnabled: boolean;
  ttlMinutes: string; resendSeconds: string; perHour: string; perDay: string; attempts: string; lockMinutes: string;
};
const draftOf = (s: Settings): Draft => ({
  smsPrimary: s.sms_primary, smsFallback: s.sms_fallback ?? "", emailProvider: s.email_provider,
  smsEnabled: s.sms_enabled, emailEnabled: s.email_enabled, ttlMinutes: String(s.code_ttl_seconds / 60),
  resendSeconds: String(s.resend_after_seconds), perHour: String(s.max_sends_per_hour), perDay: String(s.max_sends_per_day),
  attempts: String(s.max_attempts), lockMinutes: String(s.lock_minutes),
});
const whole = (text: string, min: number, max: number) => {
  const n = Number(text.trim());
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
};

// Sign-in codes: which companies send them, and the limits that keep costs down and stop abuse.
// Provider keys are never entered here; they are Edge Function secrets on the server.
export default function SignInCodes() {
  const admin = useAdmin();
  const canEdit = admin.role === "platform_owner" || admin.role === "admin";
  const [settings, setSettings] = useState<Settings | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [summary, setSummary] = useState<Summary[]>([]);
  const [recent, setRecent] = useState<Delivery[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [s, sum, rec] = await Promise.all([
      supabase!.from("otp_settings").select("sms_primary, sms_fallback, email_provider, sms_enabled, email_enabled, code_ttl_seconds, resend_after_seconds, max_sends_per_hour, max_sends_per_day, max_attempts, lock_minutes, updated_at").eq("id", 1).single(),
      supabase!.rpc("otp_summary", { p_hours: 24 }),
      supabase!.from("otp_deliveries").select("id, channel, provider, try_number, status, cost, error, created_at").order("created_at", { ascending: false }).limit(25),
    ]);
    if (s.error) return setError(s.error.message);
    setSettings(s.data as Settings);
    setDraft(draftOf(s.data as Settings));
    setSummary((sum.data as Summary[] | null) ?? []);
    setRecent((rec.data as Delivery[] | null) ?? []);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const edit = (patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d));

  const save = async () => {
    if (!draft) return;
    const ttl = whole(draft.ttlMinutes, 2, 15);
    const resend = whole(draft.resendSeconds, 30, 600);
    const perHour = whole(draft.perHour, 1, 20);
    const perDay = whole(draft.perDay, 1, 50);
    const attempts = whole(draft.attempts, 3, 10);
    const lock = whole(draft.lockMinutes, 5, 1440);
    if (ttl == null) return setError("Codes must last between 2 and 15 minutes.");
    if (resend == null) return setError("The wait before a new code must be between 30 and 600 seconds.");
    if (perHour == null || perDay == null || perDay < perHour) return setError("Codes per hour must be 1 to 20, and codes per day 1 to 50 and at least the hourly number.");
    if (attempts == null) return setError("Allow between 3 and 10 tries per code.");
    if (lock == null) return setError("The lock must last between 5 and 1,440 minutes.");
    if (draft.smsFallback && draft.smsFallback === draft.smsPrimary) return setError("Choose a different company for the fallback, or none.");
    setBusy(true);
    setError(null);
    setNotice(null);
    const { error: e } = await supabase!.rpc("set_otp_settings", {
      p_sms_primary: draft.smsPrimary, p_sms_fallback: draft.smsFallback || null, p_email_provider: draft.emailProvider,
      p_sms_enabled: draft.smsEnabled, p_email_enabled: draft.emailEnabled, p_code_ttl_seconds: ttl * 60,
      p_resend_after_seconds: resend, p_max_sends_per_hour: perHour, p_max_sends_per_day: perDay,
      p_max_attempts: attempts, p_lock_minutes: lock,
    });
    setBusy(false);
    if (e) return setError(e.message);
    setNotice("Saved. The next code sent uses these settings. Existing accounts are not affected.");
    await load();
  };

  const number = (label: string, key: keyof Draft, help: string) => (
    <label style={{ flex: "1 1 160px" }}>
      {label}
      <input inputMode="numeric" value={String(draft![key])} disabled={!canEdit} onChange={(e) => edit({ [key]: e.target.value })} />
      <span className="muted small">{help}</span>
    </label>
  );

  return (
    <>
      <h1>Sign-in codes</h1>
      <p className="muted">
        People sign in with a 6-digit code sent by email or SMS. The app offers email first because it costs nothing;
        SMS goes only to Kenyan mobile numbers, as one short message. Accounts are linked to the phone number or email,
        not to the company that sends the code, so changing companies here never affects anyone&apos;s account.
        {canEdit ? " Changes are recorded in the audit log." : " Only the platform owner and administrators can change these settings."}
      </p>
      {notice ? <p className="notice">{notice}</p> : null}
      {error ? <p className="error">{error}</p> : null}
      {!settings && !error ? <p className="muted">Loading…</p> : null}

      {settings && draft ? (
        <div className="stack">
          <section className="card">
            <h2 style={{ marginTop: 0 }}>Who sends the codes</h2>
            <div className="row" style={{ alignItems: "flex-start" }}>
              <label style={{ flex: "1 1 220px" }}>
                SMS company
                <select value={draft.smsPrimary} disabled={!canEdit} onChange={(e) => edit({ smsPrimary: e.target.value })}>
                  {Object.entries(SMS_PROVIDERS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </label>
              <label style={{ flex: "1 1 220px" }}>
                SMS fallback
                <select value={draft.smsFallback} disabled={!canEdit} onChange={(e) => edit({ smsFallback: e.target.value })}>
                  <option value="">None</option>
                  {Object.entries(SMS_PROVIDERS).filter(([v]) => v !== draft.smsPrimary && v !== "log").map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
                <span className="muted small">Used only when the first company fails to take the message, so a code is never paid for twice.</span>
              </label>
              <label style={{ flex: "1 1 220px" }}>
                Email company
                <select value={draft.emailProvider} disabled={!canEdit} onChange={(e) => edit({ emailProvider: e.target.value })}>
                  {Object.entries(EMAIL_PROVIDERS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </label>
            </div>
            <div className="row" style={{ marginTop: 12 }}>
              <label className="row" style={{ gap: 8 }}>
                <input type="checkbox" checked={draft.emailEnabled} disabled={!canEdit} onChange={(e) => edit({ emailEnabled: e.target.checked })} />
                Codes by email
              </label>
              <label className="row" style={{ gap: 8 }}>
                <input type="checkbox" checked={draft.smsEnabled} disabled={!canEdit} onChange={(e) => edit({ smsEnabled: e.target.checked })} />
                Codes by SMS
              </label>
            </div>
            <p className="muted small">
              Each company needs its key saved as a server secret first (see the README). A company without its key
              fails safely: the person is told to try again or use the other channel.
            </p>
          </section>

          <section className="card">
            <h2 style={{ marginTop: 0 }}>Limits</h2>
            <div className="row" style={{ alignItems: "flex-start" }}>
              {number("Code lasts", "ttlMinutes", "minutes (2 to 15)")}
              {number("Wait before a new code", "resendSeconds", "seconds")}
              {number("Codes per hour", "perHour", "per phone or email")}
              {number("Codes per day", "perDay", "per phone or email")}
              {number("Tries per code", "attempts", "then the code stops working")}
              {number("Lock after too many tries", "lockMinutes", "minutes")}
            </div>
            <p className="muted small">
              No more than 20 codes an hour are sent for any one network address. Last changed {formatDateTime(settings.updated_at)}.
            </p>
            {canEdit ? (
              <button className="btn" disabled={busy} onClick={() => void save()}>{busy ? "Saving…" : "Save settings"}</button>
            ) : null}
          </section>

          <section>
            <h2>Last 24 hours</h2>
            {summary.length === 0 ? <p className="muted">No codes sent in the last 24 hours.</p> : (
              <table>
                <thead><tr><th>Channel</th><th>Company</th><th>Sent</th><th>Failed</th><th>Delivered</th><th>Not delivered</th></tr></thead>
                <tbody>
                  {summary.map((s) => (
                    <tr key={`${s.channel}-${s.provider}`}>
                      <td>{s.channel === "sms" ? "SMS" : "Email"}</td><td>{providerName(s.provider)}</td>
                      <td>{s.sent}</td><td>{s.failed}</td><td>{s.delivered}</td><td>{s.undelivered}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <p className="muted small">Delivered and Not delivered come from the SMS company&apos;s delivery reports, where it sends them.</p>
          </section>

          <section>
            <h2>Recent sends</h2>
            {recent.length === 0 ? <p className="muted">Nothing sent yet.</p> : (
              <table>
                <thead><tr><th>Time</th><th>Channel</th><th>Company</th><th>Try</th><th>Status</th><th>Cost</th><th>Problem</th></tr></thead>
                <tbody>
                  {recent.map((d) => {
                    const st = STATUS_LABELS[d.status] ?? { label: d.status, tone: "" };
                    return (
                      <tr key={d.id}>
                        <td>{formatDateTime(d.created_at)}</td>
                        <td>{d.channel === "sms" ? "SMS" : "Email"}</td>
                        <td>{providerName(d.provider)}</td>
                        <td>{d.try_number === 1 ? "First" : "Fallback"}</td>
                        <td><span className={`tag ${st.tone}`}>{st.label}</span></td>
                        <td>{d.cost ?? "—"}</td>
                        <td className="small">{d.error ?? ""}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            <p className="muted small">Phone numbers and email addresses are not shown here.</p>
          </section>
        </div>
      ) : null}
    </>
  );
}
