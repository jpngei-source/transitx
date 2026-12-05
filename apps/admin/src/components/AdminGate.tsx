"use client";

import { createContext, useCallback, useContext, useEffect, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon, type IconName } from "@/components/Icon";
import type { Session } from "@supabase/supabase-js";
import { isConfigured, supabase } from "@/lib/supabase";
import { ROLE_LABELS } from "@/lib/format";

export type AdminRole = "platform_owner" | "admin" | "reviewer" | "support";
type Admin = { userId: string; role: AdminRole; name: string; email: string | null };

const AdminContext = createContext<Admin | null>(null);

/** The signed-in administrator. Only available inside AdminGate, after two-factor sign-in. */
export function useAdmin(): Admin {
  const a = useContext(AdminContext);
  if (!a) throw new Error("useAdmin must be used inside AdminGate");
  return a;
}

type Stage =
  | { kind: "loading" }
  | { kind: "signed-out" }
  | { kind: "not-admin" }
  | { kind: "enrol"; factorId: string; qr: string; secret: string }
  | { kind: "verify"; factorId: string }
  | { kind: "ready"; admin: Admin };

// Sign-in has three steps: email and password, then an authenticator-app code, then the
// administrator check. The database ignores admin roles in sessions without the second factor,
// so this screen is a convenience, not the security boundary.
export function AdminGate({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [stage, setStage] = useState<Stage>({ kind: "loading" });
  const [error, setError] = useState<string | null>(null);
  // Arrived from a "reset your password" email: after the usual two-factor step, ask for a new password.
  const [recovery, setRecovery] = useState(() => typeof window !== "undefined" && /type=recovery/.test(window.location.hash));

  useEffect(() => {
    if (!supabase) return;
    void supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((event, s) => {
      if (event === "PASSWORD_RECOVERY") setRecovery(true);
      setSession(s);
    });
    return () => data.subscription.unsubscribe();
  }, []);

  const resolve = useCallback(async (s: Session | null | undefined) => {
    if (!supabase || s === undefined) return;
    if (!s) return setStage({ kind: "signed-out" });
    setError(null);

    // Admins can read their own admin row before the second factor; nothing else.
    const row = await supabase.from("platform_admins").select("role").eq("user_id", s.user.id).maybeSingle();
    if (row.error) return setError(row.error.message);
    if (!row.data) return setStage({ kind: "not-admin" });

    const aal = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (aal.error) return setError(aal.error.message);

    if (aal.data.currentLevel !== "aal2") {
      const factors = await supabase.auth.mfa.listFactors();
      if (factors.error) return setError(factors.error.message);
      const verified = factors.data.totp.find((f) => f.status === "verified");
      if (verified) return setStage({ kind: "verify", factorId: verified.id });
      // First sign-in: clear any half-finished set-up, then start a fresh one.
      for (const f of factors.data.all.filter((f) => f.status === "unverified")) {
        await supabase.auth.mfa.unenroll({ factorId: f.id });
      }
      const enrolled = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: "Sojona admin" });
      if (enrolled.error) return setError(enrolled.error.message);
      return setStage({ kind: "enrol", factorId: enrolled.data.id, qr: enrolled.data.totp.qr_code, secret: enrolled.data.totp.secret });
    }

    const profile = await supabase.from("profiles").select("display_name, email").eq("id", s.user.id).maybeSingle();
    setStage({
      kind: "ready",
      admin: {
        userId: s.user.id,
        role: row.data.role as AdminRole,
        name: profile.data?.display_name ?? s.user.email ?? "Administrator",
        email: profile.data?.email ?? s.user.email ?? null,
      },
    });
  }, []);

  useEffect(() => {
    void resolve(session);
  }, [session, resolve]);

  if (!isConfigured || !supabase) {
    return (
      <Centered title="Not connected">
        <p className="muted">
          This build has no Supabase settings. Copy <code>.env.example</code> to <code>.env.local</code>, fill in the
          project URL and publishable key, and build again.
        </p>
      </Centered>
    );
  }

  const signOut = () => void supabase!.auth.signOut();

  switch (stage.kind) {
    case "loading":
      return <Centered title="Signing in"><p className="muted">Loading…</p>{error ? <p className="error">{error}</p> : null}</Centered>;
    case "signed-out":
      return <SignIn />;
    case "not-admin":
      return (
        <Centered title="No admin access">
          <p className="muted">This account is not a Sojona administrator. Ask the platform owner to add you.</p>
          <button className="btn secondary" onClick={signOut}>Sign out</button>
        </Centered>
      );
    case "enrol":
      return (
        <Centered title="Set up two-factor sign-in">
          <p className="muted">
            Admin accounts need a second step at sign-in. Scan this code with an authenticator app (Google Authenticator,
            Microsoft Authenticator or 1Password), then enter the 6-digit code it shows.
          </p>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="qr" src={stage.qr} alt="QR code for your authenticator app" width={180} height={180} />
          <p className="muted small">Can't scan? Enter this key in the app instead: <code className="secret">{stage.secret}</code></p>
          <CodeForm factorId={stage.factorId} onDone={() => void resolve(session)} />
          {error ? <p className="error">{error}</p> : null}
          <button className="btn quiet" onClick={signOut}>Cancel and sign out</button>
        </Centered>
      );
    case "verify":
      return (
        <Centered title="Enter your authenticator code">
          <p className="muted">Open your authenticator app and enter the 6-digit code for Sojona.</p>
          <CodeForm factorId={stage.factorId} onDone={() => void resolve(session)} />
          {error ? <p className="error">{error}</p> : null}
          <button className="btn quiet" onClick={signOut}>Use a different account</button>
        </Centered>
      );
    case "ready":
      if (recovery) return <NewPassword onDone={() => setRecovery(false)} />;
      return (
        <AdminContext.Provider value={stage.admin}>
          <Shell admin={stage.admin} onSignOut={signOut}>{children}</Shell>
        </AdminContext.Provider>
      );
  }
}

function SignIn() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resetSent, setResetSent] = useState(false);
  const forgot = async () => {
    if (!email.trim()) return setError("Type your email above first, then press “Forgot password?” again.");
    setBusy(true);
    setError(null);
    const { error: err } = await supabase!.auth.resetPasswordForEmail(email.trim(), { redirectTo: `${window.location.origin}/` });
    setBusy(false);
    if (err) return setError(err.message);
    setResetSent(true);
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const { error: err } = await supabase!.auth.signInWithPassword({ email: email.trim(), password });
    setBusy(false);
    if (err) setError(err.message === "Invalid login credentials" ? "That email and password don't match an account." : err.message);
  };
  return (
    <Centered title="Sign in">
      <p className="muted">Use your administrator account.</p>
      <form onSubmit={submit} className="stack">
        <label>Email<input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <label>Password<input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        {error ? <p className="error">{error}</p> : null}
        <button className="btn" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
      </form>
      {resetSent ? (
        <p className="success">If that email belongs to an account, a reset link is on its way. Open it on this computer.</p>
      ) : (
        <button className="btn quiet" disabled={busy} onClick={() => void forgot()}>Forgot password?</button>
      )}
    </Centered>
  );
}

// Last step of a password reset: the person has already passed the two-factor check.
function NewPassword({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (password.length < 10) return setError("Use at least 10 characters.");
    if (password !== again) return setError("The two passwords don't match.");
    setBusy(true);
    setError(null);
    const { error: err } = await supabase!.auth.updateUser({ password });
    setBusy(false);
    if (err) return setError(err.message);
    window.history.replaceState(null, "", window.location.pathname);
    onDone();
  };
  return (
    <Centered title="Choose a new password">
      <p className="muted">Pick a password you don&apos;t use anywhere else. A password manager can remember it for you.</p>
      <form onSubmit={submit} className="stack">
        <label>New password<input type="password" autoComplete="new-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        <label>New password again<input type="password" autoComplete="new-password" required value={again} onChange={(e) => setAgain(e.target.value)} /></label>
        {error ? <p className="error">{error}</p> : null}
        <button className="btn" disabled={busy}>{busy ? "Saving…" : "Save new password"}</button>
      </form>
    </Centered>
  );
}

function CodeForm({ factorId, onDone }: { factorId: string; onDone: () => void }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const { error: err } = await supabase!.auth.mfa.challengeAndVerify({ factorId, code: code.trim() });
    setBusy(false);
    if (err) return setError("That code didn't work. Codes change every 30 seconds, so try the current one.");
    onDone();
  };
  return (
    <form onSubmit={submit} className="stack">
      <label>
        6-digit code
        <input
          inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required autoFocus
          value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
        />
      </label>
      {error ? <p className="error">{error}</p> : null}
      <button className="btn" disabled={busy || code.length !== 6}>{busy ? "Checking…" : "Continue"}</button>
    </form>
  );
}

function Centered({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="centered">
      <div className="panel">
        <div className="brand"><span className="logo">S</span>Sojona <span>Admin</span></div>
        <h1>{title}</h1>
        {children}
      </div>
    </main>
  );
}

type NavItem = { href: string; label: string; icon: IconName; count?: number; show?: boolean };

// The side menu groups pages by what the administrator is doing: work waiting for a decision,
// money and prices, and settings. Red counts show what needs attention now.
function Shell({ admin, onSignOut, children }: { admin: Admin; onSignOut: () => void; children: ReactNode }) {
  const isOwner = admin.role === "platform_owner";
  const canReview = admin.role !== "support";
  const canAudit = admin.role === "platform_owner" || admin.role === "admin";
  const counts = useAttention();
  const path = usePathname() ?? "/";
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [path]);

  const groups: { title?: string; items: NavItem[] }[] = [
    { items: [{ href: "/", label: "Overview", icon: "home" }] },
    { title: "To review", items: [
      { href: "/verification/", label: "Verifications", icon: "idcard", count: counts.verifications, show: canReview },
      { href: "/accounts/", label: "Account reviews", icon: "flag", count: counts.accounts },
      { href: "/safety/", label: "Safety alerts", icon: "alert", count: counts.safety },
      { href: "/top-ups/", label: "Top-ups to confirm", icon: "phone", count: counts.topUps },
    ] },
    { title: "Money", items: [
      { href: "/wallets/", label: "Fees & wallets", icon: "wallet" },
      { href: "/fares/", label: "Fares", icon: "car" },
      { href: "/promotions/", label: "Pilot & promotions", icon: "gift" },
    ] },
    { title: "Settings", items: [
      { href: "/sign-in-codes/", label: "Sign-in codes", icon: "key" },
      { href: "/admins/", label: "Administrators", icon: "users", show: isOwner },
      { href: "/audit/", label: "Audit log", icon: "list", show: canAudit },
    ] },
  ];
  const active = (href: string) => (href === "/" ? path === "/" : path.startsWith(href) || (href === "/verification/" && path.startsWith("/submission")));
  const initials = admin.name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();

  return (
    <div className={`shell${open ? " open" : ""}`}>
      <aside className="sidebar" aria-label="Main menu">
        <Link href="/" className="brand"><span className="logo">S</span>Sojona <span>Admin</span></Link>
        {groups.map((g, i) => (
          <nav key={i} className="navgroup" aria-label={g.title ?? "Overview"}>
            {g.title ? <p>{g.title}</p> : null}
            {g.items.filter((x) => x.show !== false).map((x) => (
              <Link key={x.href} href={x.href} className="navlink" aria-current={active(x.href) ? "page" : undefined}>
                <Icon name={x.icon} size={19} />
                {x.label}
                {x.count ? <span className="count" aria-label={`${x.count} waiting`}>{x.count > 99 ? "99+" : x.count}</span> : null}
              </Link>
            ))}
          </nav>
        ))}
        <div className="me">
          <span className="avatar" aria-hidden="true">{initials || "A"}</span>
          <div className="who"><strong>{admin.name}</strong><span>{ROLE_LABELS[admin.role]}</span></div>
          <button onClick={onSignOut} title="Sign out" aria-label="Sign out"><Icon name="out" size={19} /></button>
        </div>
      </aside>
      <div className="scrim" onClick={() => setOpen(false)} aria-hidden="true" />
      <div style={{ minWidth: 0 }}>
        <header className="mobilebar">
          <button onClick={() => setOpen(true)} aria-label="Open menu"><Icon name="menu" size={22} /></button>
          <Link href="/" className="brand"><span className="logo">S</span>Sojona <span>Admin</span></Link>
        </header>
        <main className="content">
          <AttentionContext.Provider value={counts}>{children}</AttentionContext.Provider>
        </main>
      </div>
    </div>
  );
}

export type Attention = { verifications: number; accounts: number; safety: number; topUps: number; refresh: () => void };
const AttentionContext = createContext<Attention>({ verifications: 0, accounts: 0, safety: 0, topUps: 0, refresh: () => undefined });
/** How many items wait in each review list. Pages call refresh() after a decision. */
export const useAttentionCounts = () => useContext(AttentionContext);

function useAttention(): Attention {
  const [n, setN] = useState({ verifications: 0, accounts: 0, safety: 0, topUps: 0 });
  const load = useCallback(async () => {
    const db = supabase!;
    const [v, a, s, t] = await Promise.all([
      db.from("verification_submissions").select("id", { count: "exact", head: true }).eq("status", "pending"),
      db.rpc("admin_abuse_cases", { p_status: "waiting" }),
      db.rpc("open_sos_alerts"),
      db.rpc("pending_send_money_topups"),
    ]);
    setN({
      verifications: v.count ?? 0,
      accounts: Array.isArray(a.data) ? a.data.length : 0,
      safety: Array.isArray(s.data) ? s.data.length : 0,
      topUps: Array.isArray(t.data) ? t.data.length : 0,
    });
  }, []);
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 60_000);
    return () => clearInterval(timer);
  }, [load]);
  return { ...n, refresh: () => void load() };
}
