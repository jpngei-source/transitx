"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { formatDateTime } from "@/lib/format";
import { useAdmin } from "@/components/AdminGate";

type Settings = { fees_enabled: boolean; currency: string; topup_min_minor: number; topup_max_minor: number; updated_at: string };
type Fee = { service: string; fee_minor: number; updated_at: string };
type Revenue = { service: string; connections: number; charged_minor: number; refunded_minor: number; net_minor: number };
type Person = { id: string; display_name: string; phone: string | null };
type Day = { day: string; connections: number; net_minor: number };
type Found = { source: "wallet" | "mpesa"; created_at: string; user_name: string; user_phone: string | null; kind: string;
  amount_minor: number; reference: string; detail: string | null };
type Entry = {
  id: string; kind: string; amount_minor: number; balance_after: number; reference: string; description: string;
  reason: string | null; created_at: string;
};

const SERVICE_LABELS: Record<string, string> = {
  motorbike: "Boda boda", tuktuk: "Tuk-tuk", car: "Taxi (car)", ride_share: "Shared ride (per booking)", cargo: "Cargo", matatu: "Matatu & bus",
  booking_link: "Bus company booking link (per click, company pays)",
  road_help_listing: "Road help listing (per 30 days, business pays)",
  road_help_contacts: "Road help contacts (24 hours, person needing help pays; also each match for a business without a paid listing)",
  road_help_match: "Road help matches (business without a paid listing pays)",
};
const ORDER = ["motorbike", "tuktuk", "car", "ride_share", "cargo", "matatu", "booking_link", "road_help_listing", "road_help_contacts"];
const KIND_LABELS: Record<string, string> = { topup: "Top-up", connection_fee: "Fee", fee_refund: "Fee returned", adjustment: "Correction", bonus: "Top-up bonus", promo: "Promo code", referral: "Invite reward" };
const PERIODS = [
  { label: "Today", days: 0 },
  { label: "Last 7 days", days: 7 },
  { label: "Last 30 days", days: 30 },
];

const money = (minor: number, currency = "KES") =>
  `${currency} ${(Number(minor) / 100).toLocaleString("en-KE", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
const wholeShillings = (text: string) => {
  const t = text.replace(/,/g, "").trim();
  return /^-?\d{1,6}$/.test(t) ? Number(t) * 100 : null;
};
const phoneVariants = (text: string) => {
  const digits = text.replace(/\D/g, "");
  const national = digits.startsWith("254") ? digits.slice(3) : digits.startsWith("0") ? digits.slice(1) : digits;
  return /^[17]\d{8}$/.test(national) ? [`254${national}`, `+254${national}`] : null;
};
/** Start of today in Nairobi (UTC+3), as an ISO time. */
function since(days: number): string {
  const now = new Date();
  const nairobiMidnight = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), -3));
  if (nairobiMidnight > now) nairobiMidnight.setUTCDate(nairobiMidnight.getUTCDate() - 1);
  nairobiMidnight.setUTCDate(nairobiMidnight.getUTCDate() - days);
  return nairobiMidnight.toISOString();
}

// Fees and wallets: what Sojona has earned, the fee switch and amounts, and individual wallets.
// Administrators can see everything here. Only the platform owner can change fees or correct a wallet,
// and every change, and every wallet looked at, is recorded in the audit log.
export default function Wallets() {
  const admin = useAdmin();
  const isOwner = admin.role === "platform_owner";
  const [settings, setSettings] = useState<Settings | null>(null);
  const [fees, setFees] = useState<Fee[]>([]);
  const [feeDrafts, setFeeDrafts] = useState<Record<string, string>>({});
  const [limits, setLimits] = useState({ min: "", max: "" });
  const [revenue, setRevenue] = useState<Record<string, Revenue[]>>({});
  const [daily, setDaily] = useState<Day[]>([]);
  const [txQuery, setTxQuery] = useState("");
  const [found, setFound] = useState<Found[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [people, setPeople] = useState<Person[] | null>(null);
  const [person, setPerson] = useState<Person | null>(null);
  const [balance, setBalance] = useState<number | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [adjust, setAdjust] = useState({ amount: "", reason: "" });

  const load = useCallback(async () => {
    const [s, f] = await Promise.all([
      supabase!.from("fee_settings").select("fees_enabled, currency, topup_min_minor, topup_max_minor, updated_at").eq("id", 1).single(),
      supabase!.from("connection_fees").select("service, fee_minor, updated_at").eq("country_code", "KE"),
    ]);
    if (s.error || f.error) return setError((s.error ?? f.error)!.message);
    const st = s.data as Settings;
    setSettings(st);
    setLimits({ min: String(Number(st.topup_min_minor) / 100), max: String(Number(st.topup_max_minor) / 100) });
    const list = (f.data as Fee[]).sort((a, b) => ORDER.indexOf(a.service) - ORDER.indexOf(b.service));
    setFees(list);
    setFeeDrafts(Object.fromEntries(list.map((x) => [x.service, String(Number(x.fee_minor) / 100)])));
    const until = new Date(Date.now() + 60_000).toISOString();
    const results = await Promise.all(PERIODS.map((p) => supabase!.rpc("fee_revenue", { p_from: since(p.days), p_to: until })));
    const bad = results.find((r) => r.error);
    if (bad?.error) return setError(bad.error.message);
    setRevenue(Object.fromEntries(PERIODS.map((p, i) => [p.label, results[i].data as Revenue[]])));
    const d = await supabase!.rpc("fee_revenue_daily", { p_days: 30 });
    if (d.error) return setError(d.error.message);
    setDaily((d.data as Day[]).map((x) => ({ ...x, connections: Number(x.connections), net_minor: Number(x.net_minor) })));
  }, []);

  const searchTransactions = async () => {
    setError(null);
    const { data, error: e } = await supabase!.rpc("admin_search_transactions", { p_query: txQuery.trim() });
    if (e) return setError(e.message);
    setFound(data as Found[]);
  };

  useEffect(() => { void load(); }, [load]);

  const run = async (key: string, fn: () => PromiseLike<{ error: { message: string } | null }>, done: string) => {
    setBusy(key);
    setError(null);
    setNotice(null);
    const { error: e } = await fn();
    setBusy(null);
    if (e) {
      setError(e.message);
      return false;
    }
    setNotice(done);
    await load();
    return true;
  };

  const toggleFees = (on: boolean) => {
    const ok = on
      ? window.confirm("Start charging fees? From now on, each side pays the fee shown below when they link up. Make sure M-Pesa top-ups are live first.")
      : window.confirm("Stop charging fees? Link-ups will be free until you switch fees back on.");
    if (!ok) return;
    void run("switch", () => supabase!.rpc("set_fee_settings", { p_fees_enabled: on, p_topup_min_minor: null, p_topup_max_minor: null }),
      on ? "Fees are on. New link-ups are charged." : "Fees are off. New link-ups are free.");
  };

  const saveLimits = () => {
    const min = wholeShillings(limits.min);
    const max = wholeShillings(limits.max);
    if (min == null || max == null || min < 100 || max < min) return setError("Enter whole shillings, with the minimum at least KSh 1 and not above the maximum.");
    void run("limits", () => supabase!.rpc("set_fee_settings", { p_fees_enabled: null, p_topup_min_minor: min, p_topup_max_minor: max }),
      "Top-up limits saved.");
  };

  const saveFee = (service: string) => {
    const minor = wholeShillings(feeDrafts[service] ?? "");
    if (minor == null || minor < 0) return setError("Enter the fee in whole shillings, like 10.");
    void run(service, () => supabase!.rpc("set_connection_fee", { p_service: service, p_fee_minor: minor }),
      `${SERVICE_LABELS[service]} fee saved. It applies to new link-ups only.`);
  };

  const search = async () => {
    setError(null);
    setPerson(null);
    const variants = phoneVariants(query);
    const base = supabase!.from("profiles").select("id, display_name, phone").limit(20);
    const { data, error: e } = variants
      ? await base.in("phone", variants)
      : await base.ilike("display_name", `%${query.trim().replace(/[%_]/g, "")}%`);
    if (e) return setError(e.message);
    setPeople(data as Person[]);
  };

  const openWallet = useCallback(async (p: Person) => {
    setPerson(p);
    setError(null);
    const { data, error: e } = await supabase!.rpc("admin_wallet", { p_user: p.id });
    if (e) return setError(e.message);
    const row = (data as { balance_minor: number; entries: Entry[] }[])[0];
    setBalance(Number(row.balance_minor));
    setEntries(row.entries);
  }, []);

  const saveAdjustment = async () => {
    if (!person) return;
    const minor = wholeShillings(adjust.amount);
    if (minor == null || minor === 0) return setError("Enter whole shillings, positive to add or negative to take away, like 50 or -20.");
    if (adjust.reason.trim().length < 5) return setError("Write the reason for the correction. It is kept in the wallet history and the audit log.");
    if (!window.confirm(`${minor > 0 ? "Add" : "Take away"} ${money(Math.abs(minor))} ${minor > 0 ? "to" : "from"} ${person.display_name}'s wallet?`)) return;
    const ok = await run("adjust", () => supabase!.rpc("adjust_wallet", { p_user: person.id, p_amount_minor: minor, p_reason: adjust.reason.trim() }),
      "Correction saved.");
    if (ok) {
      setAdjust({ amount: "", reason: "" });
      await openWallet(person);
    }
  };

  const currency = settings?.currency ?? "KES";

  return (
    <>
      <h1>Fees and wallets</h1>
      <p className="muted">
        Sojona earns a small fixed fee from each side when a passenger and a driver link up, plus the Road help and booking-link fees below. Fares go straight to the driver.
        Wallets hold fee credit only, topped up with M-Pesa, and can&apos;t be withdrawn.
        {isOwner ? " Every change here is recorded in the audit log." : " Only the platform owner can change fees or correct a wallet."}
      </p>
      {notice ? <p className="notice">{notice}</p> : null}
      {error ? <p className="error">{error}</p> : null}
      {!settings && !error ? <p className="muted">Loading…</p> : null}

      {settings ? (
        <div className="stack">
          <section className="card">
            <h2 style={{ marginTop: 0 }}>Fee income</h2>
            <div className="row" style={{ alignItems: "stretch" }}>
              {PERIODS.map((p) => {
                const rows = revenue[p.label] ?? [];
                const total = rows.reduce((s, r) => s + Number(r.net_minor), 0);
                const count = rows.reduce((s, r) => s + Number(r.connections), 0);
                return (
                  <div key={p.label} className="card" style={{ flex: "1 1 180px" }}>
                    <div className="muted small">{p.label}</div>
                    <div style={{ fontSize: 26, fontWeight: 700, margin: "4px 0" }}>{money(total, currency)}</div>
                    <div className="muted small">{`${count} link-up${count === 1 ? "" : "s"}, after refunds`}</div>
                  </div>
                );
              })}
            </div>
            {(revenue["Last 30 days"] ?? []).length ? (
              <table style={{ marginTop: 16 }}>
                <thead><tr><th>Last 30 days</th><th>Link-ups</th><th>Charged</th><th>Returned</th><th>Net</th></tr></thead>
                <tbody>
                  {revenue["Last 30 days"].map((r) => (
                    <tr key={r.service}>
                      <td>{SERVICE_LABELS[r.service] ?? r.service}</td>
                      <td>{r.connections}</td>
                      <td>{money(r.charged_minor, currency)}</td>
                      <td>{money(r.refunded_minor, currency)}</td>
                      <td><strong>{money(r.net_minor, currency)}</strong></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
            <DailyChart days={daily} currency={currency} />
          </section>

          <section className="card">
            <h2 style={{ marginTop: 0 }}>Find a transaction</h2>
            <p className="muted small">
              Search by Sojona reference (FEE-…, TOP-…, REF-…), M-Pesa receipt, phone number or name. Searches are recorded in the audit log.
            </p>
            <form className="row" onSubmit={(e) => { e.preventDefault(); void searchTransactions(); }}>
              <input style={{ flex: "1 1 260px" }} placeholder="e.g. SKA1B2C3D4, FEE-3F2A…, 0712 345 678" value={txQuery}
                aria-label="Reference, receipt, phone or name" onChange={(e) => setTxQuery(e.target.value)} />
              <button className="btn" disabled={txQuery.trim().length < 3}>Search</button>
            </form>
            {found ? (
              found.length === 0 ? <p className="muted">Nothing found.</p> : (
                <table style={{ marginTop: 12 }}>
                  <thead><tr><th>When</th><th>Who</th><th>What</th><th>Amount</th><th>Reference</th></tr></thead>
                  <tbody>
                    {found.map((f, i) => (
                      <tr key={`${f.reference}-${i}`}>
                        <td className="small">{formatDateTime(f.created_at)}</td>
                        <td>{f.user_name}<div className="muted small">{f.user_phone ?? ""}</div></td>
                        <td>
                          <span className="tag">{f.source === "mpesa" ? "M-Pesa" : KIND_LABELS[f.kind] ?? f.kind}</span>
                          {f.source === "mpesa" ? ` ${f.kind.replace(":", " · ")}` : null}
                          {f.detail ? <div className="muted small">{f.detail}</div> : null}
                        </td>
                        <td>{`${f.source === "wallet" && Number(f.amount_minor) > 0 ? "+" : ""}${money(f.amount_minor, currency)}`}</td>
                        <td className="small"><code>{f.reference}</code></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )
            ) : null}
          </section>

          <section className="card">
            <div className="row" style={{ justifyContent: "space-between" }}>
              <h2 style={{ margin: 0 }}>Charging fees</h2>
              <span className={`tag ${settings.fees_enabled ? "success" : "warning"}`}>{settings.fees_enabled ? "On" : "Off (free period)"}</span>
            </div>
            <p className="muted small">
              {settings.fees_enabled
                ? "Each side is charged when they link up. If one side is short, the other can choose to pay both."
                : "Link-ups are recorded but nobody is charged. Switch fees on once live M-Pesa top-ups are working."}
              {` Last changed ${formatDateTime(settings.updated_at)}.`}
            </p>
            {isOwner ? (
              <button className={`btn ${settings.fees_enabled ? "secondary" : ""}`} disabled={busy === "switch"}
                onClick={() => toggleFees(!settings.fees_enabled)}>
                {settings.fees_enabled ? "Switch fees off" : "Switch fees on"}
              </button>
            ) : null}
          </section>

          <section className="card">
            <h2 style={{ marginTop: 0 }}>Fee amounts</h2>
            <table>
              <thead><tr><th>Service</th><th>Amount ({currency})</th><th>Last changed</th>{isOwner ? <th /> : null}</tr></thead>
              <tbody>
                {fees.map((f) => (
                  <tr key={f.service}>
                    <td>{SERVICE_LABELS[f.service] ?? f.service}</td>
                    <td>
                      {isOwner ? (
                        <input inputMode="numeric" style={{ maxWidth: 120 }} value={feeDrafts[f.service] ?? ""}
                          aria-label={`${SERVICE_LABELS[f.service]} fee in shillings`}
                          onChange={(e) => setFeeDrafts((d) => ({ ...d, [f.service]: e.target.value }))} />
                      ) : money(f.fee_minor, currency)}
                    </td>
                    <td className="muted small">{formatDateTime(f.updated_at)}</td>
                    {isOwner ? (
                      <td><button className="btn secondary" disabled={busy === f.service} onClick={() => saveFee(f.service)}>Save</button></td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="card">
            <h2 style={{ marginTop: 0 }}>Top-up limits</h2>
            <p className="muted small">Per M-Pesa top-up, in whole shillings. The app and the server both enforce these.</p>
            <div className="row" style={{ alignItems: "flex-end" }}>
              <label style={{ flex: "1 1 140px" }}>Minimum
                <input inputMode="numeric" value={limits.min} disabled={!isOwner} onChange={(e) => setLimits((l) => ({ ...l, min: e.target.value }))} />
              </label>
              <label style={{ flex: "1 1 140px" }}>Maximum
                <input inputMode="numeric" value={limits.max} disabled={!isOwner} onChange={(e) => setLimits((l) => ({ ...l, max: e.target.value }))} />
              </label>
              {isOwner ? <button className="btn secondary" disabled={busy === "limits"} onClick={saveLimits}>Save limits</button> : null}
            </div>
          </section>

          <section className="card">
            <h2 style={{ marginTop: 0 }}>Look up a wallet</h2>
            <form className="row" onSubmit={(e) => { e.preventDefault(); void search(); }}>
              <input style={{ flex: "1 1 260px" }} placeholder="Phone number (0712 345 678) or name" value={query}
                aria-label="Phone number or name" onChange={(e) => setQuery(e.target.value)} />
              <button className="btn" disabled={query.trim().length < 2}>Search</button>
            </form>
            {people && !person ? (
              people.length === 0 ? <p className="muted">Nobody found.</p> : (
                <table style={{ marginTop: 12 }}>
                  <tbody>
                    {people.map((p) => (
                      <tr key={p.id}>
                        <td>{p.display_name}</td>
                        <td className="muted">{p.phone ?? "No phone"}</td>
                        <td><button className="btn quiet" onClick={() => void openWallet(p)}>Open wallet</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )
            ) : null}

            {person ? (
              <div style={{ marginTop: 16 }}>
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <div>
                    <strong>{person.display_name}</strong> <span className="muted">{person.phone ?? ""}</span>
                    <div style={{ fontSize: 22, fontWeight: 700 }}>{balance == null ? "…" : money(balance, currency)}</div>
                  </div>
                  <button className="btn quiet" onClick={() => setPerson(null)}>Back to results</button>
                </div>
                <p className="muted small">Opening a wallet is recorded in the audit log.</p>
                {entries.length === 0 ? <p className="muted">No wallet activity.</p> : (
                  <table>
                    <thead><tr><th>When</th><th>What</th><th>Amount</th><th>Balance</th><th>Reference</th></tr></thead>
                    <tbody>
                      {entries.map((e) => (
                        <tr key={e.id}>
                          <td className="small">{formatDateTime(e.created_at)}</td>
                          <td>
                            <span className="tag">{KIND_LABELS[e.kind] ?? e.kind}</span> {e.description}
                            {e.reason ? <div className="muted small">{`Reason: ${e.reason}`}</div> : null}
                          </td>
                          <td>{`${Number(e.amount_minor) > 0 ? "+" : ""}${money(e.amount_minor, currency)}`}</td>
                          <td>{money(e.balance_after, currency)}</td>
                          <td className="small"><code>{e.reference}</code></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {isOwner ? (
                  <div className="card" style={{ marginTop: 16 }}>
                    <h3 style={{ marginTop: 0 }}>Correct this wallet</h3>
                    <p className="muted small">For mistakes only, such as an M-Pesa payment that didn&apos;t credit. Use a negative amount to take credit away. The balance can&apos;t go below zero.</p>
                    <div className="row" style={{ alignItems: "flex-end" }}>
                      <label style={{ flex: "0 1 160px" }}>Amount ({currency})
                        <input inputMode="numeric" value={adjust.amount} onChange={(e) => setAdjust((a) => ({ ...a, amount: e.target.value }))} />
                      </label>
                      <label style={{ flex: "1 1 280px" }}>Reason
                        <input value={adjust.reason} maxLength={300} placeholder="e.g. M-Pesa receipt SKA1B2C3D4 paid but not credited"
                          onChange={(e) => setAdjust((a) => ({ ...a, reason: e.target.value }))} />
                      </label>
                      <button className="btn" disabled={busy === "adjust"} onClick={() => void saveAdjustment()}>Save correction</button>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
          </section>
        </div>
      ) : null}
    </>
  );
}

/** Net fee income for each of the last 30 days (Nairobi time), as simple bars with exact values on hover. */
function DailyChart({ days, currency }: { days: Day[]; currency: string }) {
  if (days.length === 0) return null;
  const max = Math.max(...days.map((d) => d.net_minor), 1);
  const total = days.reduce((s, d) => s + d.net_minor, 0);
  const label = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-KE", { day: "numeric", month: "short", timeZone: "UTC" });
  return (
    <figure style={{ margin: "20px 0 0" }}>
      <figcaption className="row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
        <strong>Net fee income per day, last 30 days</strong>
        <span className="muted small">{`${money(total, currency)} in total`}</span>
      </figcaption>
      <div role="img" aria-label={`Daily net fee income. Highest day ${money(max, currency)}.`}
        style={{ display: "flex", alignItems: "flex-end", gap: 3, height: 120, borderBottom: "1px solid var(--line)" }}>
        {days.map((d) => (
          <div key={d.day} title={`${label(d.day)}: ${money(d.net_minor, currency)} from ${d.connections} link-up${d.connections === 1 ? "" : "s"}`}
            style={{ flex: 1, minWidth: 4, height: `${Math.max((d.net_minor / max) * 100, d.net_minor > 0 ? 3 : 0)}%`,
              background: "var(--brand)", borderRadius: "3px 3px 0 0" }} />
        ))}
      </div>
      <div className="row muted small" style={{ justifyContent: "space-between", marginTop: 4 }}>
        <span>{label(days[0].day)}</span><span>{label(days[days.length - 1].day)}</span>
      </div>
    </figure>
  );
}
