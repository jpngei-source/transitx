"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { displayPhone, formatDateTime } from "@/lib/format";
import { useAdmin } from "@/components/AdminGate";

type Claim = {
  id: string; created_at: string; user_id: string; name: string | null; account_phone: string | null;
  payer_phone: string; amount_minor: number; code: string;
};
type SendMoney = { send_money_enabled: boolean; send_money_number: string | null; send_money_name: string | null };

const ksh = (minor: number) => `KSh ${(Number(minor) / 100).toLocaleString("en-KE")}`;
const REFRESH_MS = 30_000;

// Send Money top-ups: people send money to the owner's M-Pesa number and type the code in the app.
// Check each one against the M-Pesa message on that phone (same code, same amount, same sender)
// before approving. Approving credits the wallet at once; both decisions are audited.
export default function TopUps() {
  const admin = useAdmin();
  const isOwner = admin.role === "platform_owner";
  const [claims, setClaims] = useState<Claim[] | null>(null);
  const [settings, setSettings] = useState<SendMoney | null>(null);
  const [form, setForm] = useState({ number: "", name: "" });
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [q, s] = await Promise.all([
      supabase!.rpc("pending_send_money_topups"),
      supabase!.from("fee_settings").select("send_money_enabled, send_money_number, send_money_name").eq("id", 1).single(),
    ]);
    if (q.error || s.error) return setError((q.error ?? s.error)!.message);
    setError(null);
    setClaims(q.data as Claim[]);
    const st = s.data as SendMoney;
    setSettings((prev) => {
      if (!prev) setForm({ number: st.send_money_number ? `0${st.send_money_number.slice(3)}` : "", name: st.send_money_name ?? "" });
      return st;
    });
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  const run = async (key: string, fn: () => PromiseLike<{ error: { message: string } | null }>, message: string) => {
    setBusy(key);
    setDone(null);
    const { error: e } = await fn();
    setBusy(null);
    if (e) return setError(e.message);
    setError(null);
    setDone(message);
    await load();
  };

  const saveSettings = (enabled: boolean) =>
    void run("settings", () => supabase!.rpc("set_send_money_topups", { p_enabled: enabled, p_number: form.number, p_name: form.name }),
      enabled ? "Send Money top-ups are on." : "Send Money top-ups are off.");

  return (
    <>
      <h1>Send Money top-ups</h1>
      <p className="muted">
        While the till&apos;s M-Pesa prompt isn&apos;t live, people can top up by sending money to your number and typing the
        M-Pesa code in the app. Before approving, find the matching M-Pesa message on that phone: the same code, the same
        amount and the same sender. Approving adds the money to their wallet straight away and can&apos;t be undone.
      </p>
      {error ? <p className="error">{error}</p> : null}
      {done ? <p className="success">{done}</p> : null}

      {settings ? (
        <section className="card" aria-label="Where people send money">
          <div className="row" style={{ justifyContent: "space-between" }}>
            <strong>Where people send money</strong>
            <span className={`tag ${settings.send_money_enabled ? "success" : "warning"}`}>{settings.send_money_enabled ? "On" : "Off"}</span>
          </div>
          {isOwner ? (
            <div className="row" style={{ marginTop: 12 }}>
              <input aria-label="M-Pesa number" placeholder="M-Pesa number, e.g. 0712 345 678" value={form.number} maxLength={16}
                onChange={(e) => setForm((f) => ({ ...f, number: e.target.value }))} />
              <input aria-label="Name M-Pesa shows" placeholder="Name M-Pesa shows, e.g. JAMES NGEI" value={form.name} maxLength={60}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} style={{ flex: 1, minWidth: 200 }} />
              <button className="btn" disabled={busy !== null} onClick={() => saveSettings(true)}>
                {busy === "settings" ? "Saving…" : settings.send_money_enabled ? "Save" : "Save and switch on"}
              </button>
              {settings.send_money_enabled ? (
                <button className="btn quiet" disabled={busy !== null} onClick={() => saveSettings(false)}>Switch off</button>
              ) : null}
            </div>
          ) : (
            <p className="muted small" style={{ marginTop: 8 }}>
              {settings.send_money_number ? `${displayPhone(settings.send_money_number)} · ${settings.send_money_name}` : "Not set."} Only the platform owner can change this.
            </p>
          )}
          <p className="muted small" style={{ marginTop: 8 }}>
            The name must match what M-Pesa shows when someone sends to this number, so people can check before they pay.
          </p>
        </section>
      ) : null}

      <h2 style={{ marginTop: 24 }}>Waiting to be checked</h2>
      {!claims && !error ? <p className="muted">Loading…</p> : null}
      {claims ? (
        claims.length === 0 ? (
          <div className="card empty">Nothing waiting.</div>
        ) : (
          <div className="stack">
            {claims.map((c) => (
              <section key={c.id} className="card" aria-label={`Top-up from ${c.name ?? "a user"}`}>
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <strong>{ksh(c.amount_minor)} · <code>{c.code}</code></strong>
                  <span className="muted small">{formatDateTime(c.created_at)}</span>
                </div>
                <dl className="facts" style={{ marginTop: 12 }}>
                  <dt>Sent from</dt><dd>{displayPhone(c.payer_phone)}</dd>
                  <dt>Sojona account</dt><dd>{c.name ?? "No name"}{c.account_phone ? ` · ${displayPhone(c.account_phone)}` : ""}</dd>
                </dl>
                <div className="row" style={{ marginTop: 16 }}>
                  <button className="btn" disabled={busy !== null}
                    onClick={() => void run(`ok-${c.id}`, () => supabase!.rpc("decide_send_money_topup", { p_intent: c.id, p_approve: true, p_note: null }),
                      `${ksh(c.amount_minor)} added to ${c.name ?? "the wallet"}.`)}>
                    {busy === `ok-${c.id}` ? "Approving…" : "Payment received, approve"}
                  </button>
                  <input aria-label="Reason for rejecting" placeholder="Reason, shown to the person" value={notes[c.id] ?? ""} maxLength={300}
                    onChange={(e) => setNotes((n) => ({ ...n, [c.id]: e.target.value }))} style={{ flex: 1, minWidth: 220 }} />
                  <button className="btn quiet" disabled={busy !== null || (notes[c.id]?.trim().length ?? 0) < 3}
                    onClick={() => void run(`no-${c.id}`, () => supabase!.rpc("decide_send_money_topup", { p_intent: c.id, p_approve: false, p_note: notes[c.id].trim() }),
                      "Rejected. The person has been told why.")}>
                    Reject
                  </button>
                </div>
              </section>
            ))}
          </div>
        )
      ) : null}
    </>
  );
}
