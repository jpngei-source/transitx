"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { formatDateTime } from "@/lib/format";
import { useAdmin } from "@/components/AdminGate";
import { Empty, PageHead } from "@/components/Page";

type Settings = { pilot_quick_start: boolean; signup_bonus_minor: number; bonus_unlock_topup_minor: number; bonus_topups: number;
  referral_reward_max_minor: number; download_url: string | null; latest_app_version: string };
type Inviter = { user_id: string; display_name: string; invite_code: string; joined: number; rewarded: number; earned_minor: number };
type Code = {
  id: string; code: string; amount_minor: number; max_redemptions: number | null; redemptions: number; credited_minor: number;
  expires_at: string | null; active: boolean; note: string | null; created_at: string;
};

const ksh = (minor: number) => `KSh ${(Number(minor) / 100).toLocaleString("en-KE")}`;
const toMinor = (shillings: string) => {
  const n = Number(shillings.replace(/[,\s]/g, ""));
  return Number.isInteger(n) && n >= 0 ? n * 100 : null;
};

// Pilot settings and promo codes. Promo codes add money to a person's wallet the moment they type
// the code, so only the platform owner creates or switches them; every change is in the audit log.
export default function Promotions() {
  const admin = useAdmin();
  const isOwner = admin.role === "platform_owner";
  const [settings, setSettings] = useState<Settings | null>(null);
  const [bonusForm, setBonusForm] = useState({ bonus: "", unlock: "", topups: "" });
  const [inviteForm, setInviteForm] = useState({ reward: "", url: "" });
  const [appVersion, setAppVersion] = useState("");
  const [inviters, setInviters] = useState<Inviter[] | null>(null);
  const [codes, setCodes] = useState<Code[] | null>(null);
  const [form, setForm] = useState({ code: "", amount: "", uses: "", expires: "", note: "" });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [s, c] = await Promise.all([
      supabase!.from("launch_settings").select("pilot_quick_start, signup_bonus_minor, bonus_unlock_topup_minor, bonus_topups, referral_reward_max_minor, download_url, latest_app_version").eq("id", 1).single(),
      supabase!.rpc("promo_code_list"),
    ]);
    const board = await supabase!.rpc("invite_leaderboard");
    if (!board.error) setInviters(board.data as Inviter[]);
    if (s.error || c.error) return setError((s.error ?? c.error)!.message);
    const st = s.data as Settings;
    setSettings((prev) => {
      if (!prev) setBonusForm({ bonus: String(Number(st.signup_bonus_minor) / 100), unlock: String(Number(st.bonus_unlock_topup_minor) / 100), topups: String(st.bonus_topups) });
      if (!prev) setInviteForm({ reward: String(Number(st.referral_reward_max_minor) / 100), url: st.download_url ?? "" });
      if (!prev) setAppVersion(st.latest_app_version);
      return st;
    });
    setCodes(c.data as Code[]);
  }, []);

  useEffect(() => { void load(); }, [load]);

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

  const saveBonus = () => {
    const bonus = toMinor(bonusForm.bonus);
    const unlock = toMinor(bonusForm.unlock);
    const topups = Number(bonusForm.topups.trim());
    if (bonus === null || unlock === null) return setError("Enter whole shillings for the limit and the smallest top-up that counts.");
    if (!Number.isInteger(topups) || topups < 1 || topups > 10) return setError("Enter how many top-ups are doubled, from 1 to 10.");
    void run("bonus", () => supabase!.rpc("set_launch_settings", { p_pilot_quick_start: null, p_signup_bonus_minor: bonus, p_bonus_unlock_topup_minor: unlock, p_bonus_topups: topups }),
      bonus === 0 ? "Top-up bonus switched off for new sign-ups."
        : `New sign-ups get their first ${topups === 1 ? "top-up" : `${topups} top-ups`} doubled, up to ${ksh(bonus)} extra each (from a top-up of ${ksh(unlock)}).`);
  };

  const saveInvites = () => {
    const reward = toMinor(inviteForm.reward);
    const url = inviteForm.url.trim();
    if (reward === null) return setError("Enter the invite reward in whole shillings.");
    if (url && !url.startsWith("https://")) return setError("The download link must start with https://");
    void run("invites", () => supabase!.rpc("set_invite_settings", { p_reward_max_minor: reward, p_download_url: url }),
      reward === 0 ? "Invite rewards switched off." : `Inviters now get up to ${ksh(reward)} for each friend's first top-up.`);
  };

  const saveAppVersion = () => {
    const v = appVersion.trim();
    if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v)) return setError("Write the version as three numbers, for example 1.0.1.");
    void run("version", () => supabase!.rpc("set_latest_app_version", { p_version: v }),
      `Phones older than ${v} now see a "Download" banner that opens the download link.`);
  };

  const setQuickStart = (on: boolean) =>
    void run("quick", () => supabase!.rpc("set_launch_settings", { p_pilot_quick_start: on, p_signup_bonus_minor: null, p_bonus_unlock_topup_minor: null }),
      on ? "Quick start is on: drivers go live with the front and back of their national ID." : "Quick start is off: drivers need every document approved.");

  const createCode = async () => {
    const amount = toMinor(form.amount);
    if (!amount) return setError("Enter the amount in whole shillings.");
    const uses = form.uses.trim() ? Number(form.uses) : null;
    if (uses !== null && (!Number.isInteger(uses) || uses < 1)) return setError("Uses must be a whole number, or empty for no limit.");
    const expires = form.expires ? new Date(`${form.expires}T23:59:59+03:00`).toISOString() : null;
    setBusy("create");
    setDone(null);
    const { data, error: e } = await supabase!.rpc("create_promo_code", {
      p_code: form.code.trim() || null, p_amount_minor: amount, p_max_redemptions: uses, p_expires_at: expires, p_note: form.note.trim() || null,
    });
    setBusy(null);
    if (e) return setError(e.message);
    setError(null);
    setForm({ code: "", amount: "", uses: "", expires: "", note: "" });
    setDone(`Code ${data as string} is ready. Each person can use it once for ${ksh(amount)}.`);
    await load();
  };

  return (
    <>
      <PageHead title="Pilot & promotions"
        intro="Quick start for drivers, the top-up bonus, and promo codes that add money to a person's wallet. Wallet money pays Sojona fees only and can't be withdrawn." />
      {error ? <p className="error">{error}</p> : null}
      {done ? <p className="success">{done}</p> : null}

      {settings ? (
        <div className="stack">
          <section className="card" aria-label="Quick start for drivers">
            <div className="row" style={{ justifyContent: "space-between" }}>
              <strong>Quick start for drivers</strong>
              <span className={`tag ${settings.pilot_quick_start ? "success" : "warning"}`}>{settings.pilot_quick_start ? "On" : "Off"}</span>
            </div>
            <p className="muted small" style={{ marginTop: 8 }}>
              While this is on, a driver who sends the front and back of their national ID can take rides straight away. Their other
              documents still come to the verification queue. Rejecting their ID stops them driving. Passengers see &ldquo;ID added&rdquo;
              for these drivers and &ldquo;Fully compliant&rdquo; once everything is approved.
            </p>
            {isOwner ? (
              <div className="row" style={{ marginTop: 12 }}>
                <button className={`btn ${settings.pilot_quick_start ? "quiet" : ""}`} disabled={busy !== null}
                  onClick={() => setQuickStart(!settings.pilot_quick_start)}>
                  {busy === "quick" ? "Saving…" : settings.pilot_quick_start ? "Switch off (full checks for everyone)" : "Switch on"}
                </button>
              </div>
            ) : null}
          </section>

          <section className="card" aria-label="Top-up bonus">
            <strong>Top-up bonus</strong>
            <p className="muted small" style={{ marginTop: 8 }}>
              A person&apos;s first top-ups (how many is set below) are each doubled, up to the limit below. With the KSh 250,000 limit
              every top-up allowed is doubled in full: top up KSh 500, get KSh 500 extra. Later top-ups get nothing extra. Changes apply
              to people who join after you make them. Set the limit to 0 to stop the bonus.
            </p>
            <div className="row" style={{ marginTop: 12 }}>
              <label className="small">Most it adds per top-up (KSh){" "}
                <input aria-label="Most the bonus adds, in shillings" value={bonusForm.bonus} disabled={!isOwner} inputMode="numeric" style={{ width: 110 }}
                  onChange={(e) => setBonusForm((f) => ({ ...f, bonus: e.target.value }))} />
              </label>
              <label className="small">Top-ups doubled{" "}
                <input aria-label="How many top-ups are doubled" value={bonusForm.topups} disabled={!isOwner} inputMode="numeric" style={{ width: 50 }}
                  onChange={(e) => setBonusForm((f) => ({ ...f, topups: e.target.value }))} />
              </label>
              <label className="small">Smallest top-up that counts (KSh){" "}
                <input aria-label="Smallest top-up that is doubled, in shillings" value={bonusForm.unlock} disabled={!isOwner} inputMode="numeric"
                  style={{ width: 90 }} onChange={(e) => setBonusForm((f) => ({ ...f, unlock: e.target.value }))} />
              </label>
              {isOwner ? <button className="btn" disabled={busy !== null} onClick={saveBonus}>{busy === "bonus" ? "Saving…" : "Save"}</button> : null}
            </div>
          </section>

          <section className="card" aria-label="Invite friends">
            <strong>Invite friends</strong>
            <p className="muted small" style={{ marginTop: 8 }}>
              Everyone has a personal invite code in the app (Account, Invite friends). When a friend enters it before their first top-up,
              the inviter gets the same amount as that first top-up, up to the reward below, once per friend. Set it to 0 to stop rewards.
              The download link goes into every shared invite. Expo links expire after about a month, so use a store page or a lasting link.
            </p>
            <div className="row" style={{ marginTop: 12 }}>
              <label className="small">Most per friend (KSh){" "}
                <input aria-label="Most an inviter gets per friend, in shillings" value={inviteForm.reward} disabled={!isOwner} inputMode="numeric"
                  style={{ width: 90 }} onChange={(e) => setInviteForm((f) => ({ ...f, reward: e.target.value }))} />
              </label>
              <label className="small" style={{ flex: 1, minWidth: 260 }}>Download link{" "}
                <input aria-label="Download link used in shared invites" value={inviteForm.url} disabled={!isOwner}
                  style={{ width: "100%" }} placeholder="https://" onChange={(e) => setInviteForm((f) => ({ ...f, url: e.target.value }))} />
              </label>
              {isOwner ? <button className="btn" disabled={busy !== null} onClick={saveInvites}>{busy === "invites" ? "Saving…" : "Save"}</button> : null}
            </div>
            <p className="muted small" style={{ marginTop: 16 }}>
              Most app changes reach phones by themselves when the app opens. Only when a new APK is needed: save its link above
              as the download link, then raise the latest version here. Phones on an older version get a banner to download it.
            </p>
            <div className="row" style={{ marginTop: 8 }}>
              <label className="small">Latest app version{" "}
                <input aria-label="Latest app version" value={appVersion} disabled={!isOwner} style={{ width: 90 }} placeholder="1.0.0"
                  onChange={(e) => setAppVersion(e.target.value)} />
              </label>
              {isOwner ? <button className="btn" disabled={busy !== null} onClick={saveAppVersion}>{busy === "version" ? "Saving…" : "Save"}</button> : null}
            </div>
            {inviters && inviters.length ? (
              <table style={{ marginTop: 16 }}>
                <thead><tr><th>Inviter</th><th>Code</th><th>Friends joined</th><th>Rewarded</th><th>Earned</th></tr></thead>
                <tbody>
                  {inviters.map((i) => (
                    <tr key={i.user_id}><td>{i.display_name}</td><td>{i.invite_code}</td><td>{i.joined}</td><td>{i.rewarded}</td><td>{ksh(i.earned_minor)}</td></tr>
                  ))}
                </tbody>
              </table>
            ) : <p className="muted small" style={{ marginTop: 12 }}>No friends have joined with an invite yet.</p>}
          </section>
        </div>
      ) : null}

      <h2 style={{ marginTop: 24 }}>Promo codes</h2>
      {isOwner ? (
        <section className="card" aria-label="New promo code">
          <strong>New promo code</strong>
          <div className="row" style={{ marginTop: 12 }}>
            <input aria-label="Code" placeholder="Code (empty = random)" value={form.code} maxLength={20} style={{ width: 170 }}
              onChange={(e) => setForm((f) => ({ ...f, code: e.target.value.toUpperCase() }))} />
            <input aria-label="Amount in shillings" placeholder="Amount (KSh)" value={form.amount} inputMode="numeric" style={{ width: 120 }}
              onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))} />
            <input aria-label="How many people can use it" placeholder="Uses (empty = no limit)" value={form.uses} inputMode="numeric" style={{ width: 180 }}
              onChange={(e) => setForm((f) => ({ ...f, uses: e.target.value }))} />
            <label className="small">Expires{" "}
              <input aria-label="Expiry date" type="date" value={form.expires} onChange={(e) => setForm((f) => ({ ...f, expires: e.target.value }))} />
            </label>
            <input aria-label="Note" placeholder="Note, e.g. Eldama Ravine boda stage" value={form.note} maxLength={200} style={{ flex: 1, minWidth: 200 }}
              onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} />
            <button className="btn" disabled={busy !== null || !form.amount.trim()} onClick={() => void createCode()}>
              {busy === "create" ? "Creating…" : "Create code"}
            </button>
          </div>
          <p className="muted small" style={{ marginTop: 8 }}>
            Each person can use a code once. Codes ignore spaces and capitals, so &ldquo;boda 50&rdquo; works for BODA50.
          </p>
        </section>
      ) : (
        <p className="muted small">Only the platform owner can create, switch off or delete promo codes.</p>
      )}

      {!codes && !error ? <p className="muted">Loading…</p> : null}
      {codes ? (
        codes.length === 0 ? (
          <div style={{ marginTop: 16 }}><Empty title="No promo codes yet" hint={isOwner ? "Create one above to give people wallet money." : undefined} /></div>
        ) : (
          <table style={{ marginTop: 16 }}>
            <thead><tr><th>Code</th><th>Amount</th><th>Used</th><th>Given out</th><th>Expires</th><th>Note</th><th>Status</th><th aria-label="Actions" /></tr></thead>
            <tbody>
              {codes.map((c) => {
                const expired = !!c.expires_at && Date.parse(c.expires_at) <= Date.now();
                const usedUp = c.max_redemptions !== null && c.redemptions >= c.max_redemptions;
                const status = !c.active ? ["Off", "warning"] : expired ? ["Expired", "warning"] : usedUp ? ["Used up", "warning"] : ["Live", "success"];
                return (
                  <tr key={c.id}>
                    <td><code>{c.code}</code></td>
                    <td style={{ whiteSpace: "nowrap" }}>{ksh(c.amount_minor)}</td>
                    <td style={{ whiteSpace: "nowrap" }}>{c.max_redemptions === null ? c.redemptions : `${c.redemptions} of ${c.max_redemptions}`}</td>
                    <td style={{ whiteSpace: "nowrap" }}>{ksh(c.credited_minor)}</td>
                    <td style={{ whiteSpace: "nowrap" }}>{c.expires_at ? formatDateTime(c.expires_at) : "Never"}</td>
                    <td className="small">{c.note ?? ""}</td>
                    <td><span className={`tag ${status[1]}`}>{status[0]}</span></td>
                    <td>
                      {!isOwner ? null : confirmDelete === c.id ? (
                        <div className="row" style={{ gap: 6, flexWrap: "nowrap", justifyContent: "flex-end" }}>
                          <span className="small muted" style={{ whiteSpace: "nowrap" }}>Delete {c.code}?</span>
                          <button className="btn danger small" disabled={busy !== null}
                            onClick={() => { setConfirmDelete(null); void run(`d-${c.id}`, () => supabase!.rpc("delete_promo_code", { p_id: c.id }),
                              c.redemptions > 0 ? `${c.code} deleted. It no longer works; the ${c.redemptions} ${c.redemptions === 1 ? "person who used it keeps" : "people who used it keep"} their money.` : `${c.code} deleted.`); }}>
                            {busy === `d-${c.id}` ? "Deleting…" : "Delete"}
                          </button>
                          <button className="btn quiet small" onClick={() => setConfirmDelete(null)}>Cancel</button>
                        </div>
                      ) : (
                        <div className="row" style={{ gap: 4, flexWrap: "nowrap", justifyContent: "flex-end" }}>
                          <button className="btn quiet small" disabled={busy !== null}
                            onClick={() => void run(`t-${c.id}`, () => supabase!.rpc("set_promo_code_active", { p_id: c.id, p_active: !c.active }),
                              c.active ? `${c.code} switched off.` : `${c.code} switched on.`)}>
                            {c.active ? "Switch off" : "Switch on"}
                          </button>
                          <button className="btn quiet small" style={{ color: "var(--danger)" }} disabled={busy !== null}
                            onClick={() => { setDone(null); setConfirmDelete(c.id); }}>
                            Delete
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )
      ) : null}
      {isOwner && codes && codes.length > 0 ? (
        <p className="muted small" style={{ marginTop: 8 }}>
          Deleting a code stops it working straight away. People who already used it keep their money, and the code stays in the audit log.
        </p>
      ) : null}
    </>
  );
}
