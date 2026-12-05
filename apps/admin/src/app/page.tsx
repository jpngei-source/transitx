"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { useAdmin, useAttentionCounts } from "@/components/AdminGate";
import { Icon, type IconName } from "@/components/Icon";
import { PageHead } from "@/components/Page";

type Day = { day: string; connections: number; net_minor: number };
type Numbers = {
  people: number | null; joinedToday: number | null; joinedWeek: number | null;
  feesOn: boolean | null; days: Day[]; promosActive: number | null; noIncome?: boolean;
};

const money = (minor: number) => `KSh ${(Number(minor) / 100).toLocaleString("en-KE", { maximumFractionDigits: 0 })}`;
/** Midnight in Nairobi (UTC+3), some days ago, as an ISO time. */
function nairobiMidnight(daysAgo: number): string {
  const now = new Date();
  const m = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), -3));
  if (m > now) m.setUTCDate(m.getUTCDate() - 1);
  m.setUTCDate(m.getUTCDate() - daysAgo);
  return m.toISOString();
}
const greeting = () => {
  const h = (new Date().getUTCHours() + 3) % 24;
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
};

// Overview: what needs a decision now, and how Sojona is doing, on one screen.
export default function Overview() {
  const admin = useAdmin();
  const attention = useAttentionCounts();
  const [n, setN] = useState<Numbers>({ people: null, joinedToday: null, joinedWeek: null, feesOn: null, days: [], promosActive: null });

  useEffect(() => {
    const db = supabase!;
    void Promise.all([
      db.from("profiles").select("id", { count: "exact", head: true }),
      db.from("profiles").select("id", { count: "exact", head: true }).gte("created_at", nairobiMidnight(0)),
      db.from("profiles").select("id", { count: "exact", head: true }).gte("created_at", nairobiMidnight(6)),
      db.from("fee_settings").select("fees_enabled").eq("id", 1).maybeSingle(),
      db.rpc("fee_revenue_daily", { p_days: 14 }),
      db.rpc("promo_code_list"),
    ]).then(([p, t, w, f, d, pr]) => setN({
      people: p.count ?? null, joinedToday: t.count ?? null, joinedWeek: w.count ?? null,
      feesOn: (f.data as { fees_enabled: boolean } | null)?.fees_enabled ?? null,
      days: ((d.data as Day[] | null) ?? []).map((x) => ({ ...x, net_minor: Number(x.net_minor), connections: Number(x.connections) })),
      noIncome: !!d.error,
      promosActive: Array.isArray(pr.data) ? (pr.data as { active: boolean }[]).filter((x) => x.active).length : null,
    }));
  }, []);

  const today = n.days.at(-1);
  const week = n.days.slice(-7).reduce((s, x) => s + x.net_minor, 0);
  const max = Math.max(1, ...n.days.map((x) => x.net_minor));
  const waiting = attention.verifications + attention.accounts + attention.safety + attention.topUps;
  // A first name to greet, unless the profile name is an email or just the brand name.
  const firstWord = admin.name.split(" ")[0];
  const first = firstWord.includes("@") || /^(sojona|administrator)$/i.test(firstWord) ? "" : firstWord;

  const todos: { href: string; icon: IconName; title: string; n: number; none: string; some: string; hot?: boolean }[] = [
    { href: "/safety/", icon: "alert", title: "Safety alerts", n: attention.safety, none: "No open alerts", some: "Someone pressed SOS. Act first.", hot: true },
    { href: "/verification/", icon: "idcard", title: "Verifications", n: attention.verifications, none: "Nobody waiting", some: "People waiting to start earning" },
    { href: "/top-ups/", icon: "phone", title: "Send Money top-ups", n: attention.topUps, none: "Nothing to confirm", some: "Check the M-Pesa messages and confirm" },
    { href: "/accounts/", icon: "flag", title: "Account reviews", n: attention.accounts, none: "No cases open", some: "Accounts flagged by the abuse checks" },
  ];

  return (
    <>
      <PageHead
        title={`${greeting()}${first ? `, ${first}` : ""}`}
        intro={waiting === 0 ? "Everything is up to date. Nothing needs a decision right now." : `${waiting} ${waiting === 1 ? "item needs" : "items need"} your attention.`}
      />

      <h2 style={{ marginTop: 0 }}>Needs attention</h2>
      <div className="cards">
        {todos.map((x) => (
          <Link key={x.href} href={x.href} className={`card todo${x.n > 0 && x.hot ? " hot" : x.n === 0 ? " calm" : ""}`}>
            <span className="ic"><Icon name={x.n === 0 ? "check" : x.icon} size={21} /></span>
            <span className="n">{x.n}</span>
            <span className="t">
              <strong>{x.title}</strong>
              <span className="muted small">{x.n > 0 ? x.some : x.none}</span>
            </span>
          </Link>
        ))}
      </div>

      <h2>How Sojona is doing</h2>
      <div className="cards">
        <div className="card stat">
          <span className="label"><Icon name="coins" size={17} />Fee income today</span>
          <span className="value">{today ? money(today.net_minor) : "—"}</span>
          <span className="hint">{today ? `${today.connections} paid ${today.connections === 1 ? "charge" : "charges"}` : n.noIncome ? "Administrators only" : "Loading…"}</span>
        </div>
        <div className="card stat">
          <span className="label"><Icon name="trend" size={17} />Last 7 days</span>
          <span className="value">{n.days.length ? money(week) : "—"}</span>
          <span className="hint">Net of refunds, Nairobi days</span>
        </div>
        <div className="card stat">
          <span className="label"><Icon name="users" size={17} />People on Sojona</span>
          <span className="value">{n.people ?? "—"}</span>
          <span className="hint">{n.joinedToday != null ? `${n.joinedToday} joined today · ${n.joinedWeek} this week` : "Loading…"}</span>
        </div>
        <div className="card stat">
          <span className="label"><Icon name="wallet" size={17} />Connection fees</span>
          <span className="value" style={{ fontSize: 22, marginTop: 4 }}>
            {n.feesOn === null ? "—" : <span className={`tag ${n.feesOn ? "success" : "warning"}`} style={{ fontSize: 14, padding: "4px 12px" }}>{n.feesOn ? "On" : "Off"}</span>}
          </span>
          <span className="hint">
            <Link href="/wallets/">Fees &amp; wallets</Link>{n.promosActive != null ? ` · ${n.promosActive} active promo ${n.promosActive === 1 ? "code" : "codes"}` : ""}
          </span>
        </div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h3 style={{ margin: 0 }}>Fee income, last 14 days</h3>
          <Link href="/wallets/" className="small">Details</Link>
        </div>
        {n.days.length ? (
          <>
            <div className="bars" role="img" aria-label="Daily fee income for the last 14 days">
              {n.days.map((x) => (
                <div key={x.day} className={x.net_minor === 0 ? "zero" : undefined}
                  style={{ height: `${Math.max(3, (x.net_minor / max) * 100)}%` }}
                  title={`${new Date(`${x.day}T12:00:00+03:00`).toLocaleDateString("en-KE", { day: "numeric", month: "short" })}: ${money(x.net_minor)}`} />
              ))}
            </div>
            <div className="barlabels">
              <span>{new Date(`${n.days[0].day}T12:00:00+03:00`).toLocaleDateString("en-KE", { day: "numeric", month: "short" })}</span>
              <span>Today</span>
            </div>
          </>
        ) : <p className="muted small">{n.noIncome ? "Only the owner and administrators see income." : "Loading…"}</p>}
      </div>
    </>
  );
}
