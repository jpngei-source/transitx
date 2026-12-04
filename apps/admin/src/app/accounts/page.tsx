"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { displayPhone, formatDateTime } from "@/lib/format";
import { useAdmin } from "@/components/AdminGate";

type Rule = "cancel_after_reveal" | "abandoned_negotiation" | "number_share";
type Case = {
  case_id: string; user_id: string; user_name: string; user_phone: string | null; rule: Rule;
  status: "open" | "restricted" | "dismissed" | "lifted"; opened_at: string; restricted_until: string | null;
  decision_note: string | null; appeal_status: "none" | "pending" | "upheld" | "overturned"; appeal_text: string | null;
  appealed_at: string | null; warnings: number; signals: { rule: Rule; at: string; context: string; with: string | null }[];
};

const RULES: Record<Rule, string> = {
  cancel_after_reveal: "Cancelled soon after a link-up",
  abandoned_negotiation: "Haggled and walked away",
  number_share: "Tried to share a number in chat",
};
const CONTEXTS: Record<string, string> = { ride: "ride", booking: "shared ride", journey: "shared-ride journey", quote: "quote" };
const VIEWS = [
  { key: "waiting", label: "Waiting for a decision" },
  { key: "restricted", label: "Restricted now" },
  { key: "all", label: "All" },
] as const;
const STATUS_TAG: Record<Case["status"], string> = { open: "warning", restricted: "danger", dismissed: "", lifted: "success" };

// Account reviews. The app warns people automatically twice; after that a case lands here. Only the platform
// owner and administrators decide, with a note the person sees. Appeals are answered here too, by someone
// other than whoever made the decision when another administrator exists. Every decision is audited.
export default function AccountReviews() {
  const admin = useAdmin();
  const canDecide = admin.role === "platform_owner" || admin.role === "admin";
  const [view, setView] = useState<(typeof VIEWS)[number]["key"]>("waiting");
  const [cases, setCases] = useState<Case[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [days, setDays] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error: e } = await supabase!.rpc("admin_abuse_cases", { p_status: view });
    if (e) return setError(e.message);
    setError(null);
    setCases(data as Case[]);
  }, [view]);

  useEffect(() => { void load(); }, [load]);

  const act = async (id: string, fn: () => PromiseLike<{ error: { message: string } | null }>, done: string) => {
    setBusy(id);
    setError(null);
    setNotice(null);
    const { error: e } = await fn();
    setBusy(null);
    if (e) return setError(e.message);
    setNotice(done);
    setNotes((n) => ({ ...n, [id]: "" }));
    await load();
  };

  const decide = (c: Case, restrict: boolean) => {
    const note = (notes[c.case_id] ?? "").trim();
    const d = Number(days[c.case_id] ?? "7");
    if (note.length < 5) return setError("Write a short note. The person sees it in the app.");
    if (restrict && !(Number.isInteger(d) && d >= 1 && d <= 365)) return setError("Restrict for 1 to 365 days.");
    if (restrict && !window.confirm(`Restrict ${c.user_name} for ${d} day${d === 1 ? "" : "s"}? They won't be able to request, quote, go online or link up until then.`)) return;
    void act(c.case_id, () => supabase!.rpc("decide_abuse_case", { p_case: c.case_id, p_restrict: restrict, p_days: restrict ? d : null, p_note: note }),
      restrict ? `${c.user_name} is restricted for ${d} day${d === 1 ? "" : "s"}. They have been told and can appeal.` : `Case closed with no action. ${c.user_name} has been told.`);
  };

  const answerAppeal = (c: Case, overturn: boolean) => {
    const note = (notes[c.case_id] ?? "").trim();
    if (note.length < 5) return setError("Write a short answer. The person sees it in the app.");
    void act(c.case_id, () => supabase!.rpc("decide_appeal", { p_case: c.case_id, p_overturn: overturn, p_note: note }),
      overturn ? `Appeal accepted. ${c.user_name}'s restriction is lifted.` : `Appeal answered. The restriction stays.`);
  };

  return (
    <>
      <h1>Account reviews</h1>
      <p className="muted">
        The app checks for three patterns over 30 days: 3 cancellations soon after a link-up, 5 abandoned negotiations with the
        same person, and 3 attempts to share a phone number before a link-up. The first two times, the person gets an automatic
        warning. After that, a case opens here. Nothing is restricted until an administrator decides.
        {canDecide ? " Decisions and appeal answers are recorded in the audit log." : " Only the platform owner and administrators can decide."}
      </p>
      <div className="tabs" role="group" aria-label="Which cases">
        {VIEWS.map((v) => (
          <button key={v.key} aria-pressed={view === v.key} onClick={() => { setView(v.key); setCases(null); }}>{v.label}</button>
        ))}
      </div>
      {notice ? <p className="notice">{notice}</p> : null}
      {error ? <p className="error">{error}</p> : null}
      {!cases && !error ? <p className="muted">Loading…</p> : null}
      {cases && cases.length === 0 ? <p className="muted">Nothing here.</p> : null}

      <div className="stack">
        {cases?.map((c) => {
          const appealWaiting = c.appeal_status === "pending";
          const decidable = c.status === "open";
          return (
            <section key={c.case_id} className="card">
              <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
                <div>
                  <h2 style={{ margin: 0 }}>{c.user_name}</h2>
                  <div className="muted small">{`${displayPhone(c.user_phone)} · case opened ${formatDateTime(c.opened_at)}`}</div>
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <span className={`tag ${STATUS_TAG[c.status]}`}>
                    {c.status === "restricted" ? `Restricted until ${formatDateTime(c.restricted_until)}` : c.status === "open" ? "Waiting" : c.status === "lifted" ? "Lifted" : "No action"}
                  </span>
                  {appealWaiting ? <span className="tag warning">Appeal waiting</span> : null}
                </div>
              </div>

              <p style={{ marginBottom: 6 }}>
                <strong>{RULES[c.rule]}</strong>
                <span className="muted">{` · ${c.warnings} warning${c.warnings === 1 ? "" : "s"} in 90 days`}</span>
              </p>
              <details>
                <summary className="small">{`What was counted (${c.signals.length})`}</summary>
                <table style={{ marginTop: 8 }}>
                  <thead><tr><th>When</th><th>Pattern</th><th>On a</th><th>With</th></tr></thead>
                  <tbody>
                    {c.signals.map((s, i) => (
                      <tr key={i}>
                        <td className="small">{formatDateTime(s.at)}</td>
                        <td>{RULES[s.rule]}</td>
                        <td>{CONTEXTS[s.context] ?? s.context}</td>
                        <td>{s.with ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>

              {c.decision_note ? <p className="small"><span className="muted">Decision note: </span>{c.decision_note}</p> : null}
              {c.appeal_text ? (
                <blockquote className="card" style={{ margin: "12px 0", background: "var(--canvas)" }}>
                  <div className="muted small">{`Appeal, ${formatDateTime(c.appealed_at)}`}</div>
                  <div style={{ whiteSpace: "pre-wrap" }}>{c.appeal_text}</div>
                </blockquote>
              ) : null}

              {canDecide && (decidable || appealWaiting) ? (
                <div className="row" style={{ alignItems: "flex-end", marginTop: 12 }}>
                  <label style={{ flex: "1 1 320px" }}>{appealWaiting ? "Answer to the appeal (the person sees this)" : "Note to the person"}
                    <input value={notes[c.case_id] ?? ""} maxLength={500}
                      placeholder={appealWaiting ? "e.g. Thanks for explaining. The restriction is lifted." : "e.g. Repeatedly sharing phone numbers in chat"}
                      onChange={(e) => setNotes((n) => ({ ...n, [c.case_id]: e.target.value }))} />
                  </label>
                  {decidable ? (
                    <>
                      <label style={{ flex: "0 1 110px" }}>Days
                        <input inputMode="numeric" value={days[c.case_id] ?? "7"} onChange={(e) => setDays((d) => ({ ...d, [c.case_id]: e.target.value }))} />
                      </label>
                      <button className="btn danger" disabled={busy === c.case_id} onClick={() => decide(c, true)}>Restrict</button>
                      <button className="btn secondary" disabled={busy === c.case_id} onClick={() => decide(c, false)}>No action</button>
                    </>
                  ) : (
                    <>
                      <button className="btn" disabled={busy === c.case_id} onClick={() => answerAppeal(c, true)}>Accept appeal and lift</button>
                      <button className="btn secondary" disabled={busy === c.case_id} onClick={() => answerAppeal(c, false)}>Keep restriction</button>
                    </>
                  )}
                </div>
              ) : null}
            </section>
          );
        })}
      </div>
    </>
  );
}
