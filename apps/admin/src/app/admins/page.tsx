"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { supabase } from "@/lib/supabase";
import { displayPhone, formatDate, normalisePhone, ROLE_LABELS } from "@/lib/format";
import { useAdmin } from "@/components/AdminGate";

type AdminRow = {
  user_id: string; role: string; granted_at: string;
  person: { display_name: string; email: string | null; phone: string | null } | null;
};
type Found = { id: string; display_name: string; email: string | null; phone: string | null };

const ASSIGNABLE = [
  { value: "admin", label: "Administrator", hint: "Reviews verifications, reads the audit log, edits requirements" },
  { value: "reviewer", label: "Reviewer", hint: "Reviews verification documents only" },
  { value: "support", label: "Support", hint: "Reads user profiles to help with questions" },
];

// Only the platform owner manages administrators. The database enforces this and records every change.
export default function Administrators() {
  const admin = useAdmin();
  const [rows, setRows] = useState<AdminRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lookup, setLookup] = useState("");
  const [found, setFound] = useState<Found | null>(null);
  const [role, setRole] = useState("reviewer");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error: e } = await supabase!
      .from("platform_admins")
      .select("user_id, role, granted_at, person:profiles!platform_admins_user_id_fkey(display_name, email, phone)")
      .order("granted_at");
    if (e) return setError(e.message);
    setRows(data as unknown as AdminRow[]);
  }, []);

  useEffect(() => { void load(); }, [load]);

  if (admin.role !== "platform_owner") return <p className="notice">Only the platform owner manages administrators.</p>;

  const find = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setFound(null);
    setNotice(null);
    const term = lookup.trim();
    const phone = normalisePhone(term);
    const isEmail = term.includes("@");
    if (!isEmail && !phone) return setError("Enter an email address or a Kenyan mobile number.");
    const q = supabase!.from("profiles").select("id, display_name, email, phone");
    // Case-insensitive exact match: escape the characters ilike treats as wildcards.
    const { data, error: err } = isEmail
      ? await q.ilike("email", term.replace(/[\\%_]/g, (c) => `\\${c}`)).limit(1)
      : await q.eq("phone", phone!).limit(1);
    if (err) return setError(err.message);
    if (!data?.length) return setError("No TransitX account uses that. The person must sign up first.");
    setFound(data[0] as Found);
  };

  const assign = async () => {
    if (!found) return;
    setBusy(true);
    setError(null);
    const { error: e } = await supabase!.rpc("set_admin_role", { p_user: found.id, p_role: role });
    setBusy(false);
    if (e) return setError(e.message);
    setNotice(`${found.display_name} is now ${ROLE_LABELS[role].toLowerCase()}. They must set up two-factor sign-in before their access works.`);
    setFound(null);
    setLookup("");
    await load();
  };

  const remove = async (row: AdminRow) => {
    if (!window.confirm(`Remove ${row.person?.display_name ?? "this person"} as ${ROLE_LABELS[row.role]}?`)) return;
    setError(null);
    const { error: e } = await supabase!.rpc("remove_admin", { p_user: row.user_id });
    if (e) return setError(e.message);
    setNotice(`${row.person?.display_name ?? "The person"} no longer has admin access.`);
    await load();
  };

  return (
    <>
      <h1>Administrators</h1>
      <p className="muted">
        People who can work in this admin site. Only you, the platform owner, can add or remove them, and every change
        is recorded in the audit log. Give each person the smallest role they need.
      </p>
      {notice ? <p className="notice">{notice}</p> : null}
      {error ? <p className="error">{error}</p> : null}

      {rows ? (
        <table>
          <thead><tr><th>Person</th><th>Role</th><th>Since</th><th aria-label="Actions" /></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.user_id}>
                <td>
                  <strong>{r.person?.display_name ?? "Unknown"}</strong>
                  <div className="muted small">{r.person?.email ?? displayPhone(r.person?.phone)}</div>
                </td>
                <td><span className={`tag ${r.role === "platform_owner" ? "success" : ""}`}>{ROLE_LABELS[r.role] ?? r.role}</span></td>
                <td>{formatDate(r.granted_at)}</td>
                <td>{r.role !== "platform_owner" ? <button className="btn quiet" onClick={() => void remove(r)}>Remove</button> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <p className="muted">Loading…</p>}

      <h2>Add someone</h2>
      <div className="card" style={{ maxWidth: 560 }}>
        <form onSubmit={find} className="row">
          <label style={{ flex: 1 }}>
            Their email or mobile number
            <input value={lookup} onChange={(e) => setLookup(e.target.value)} placeholder="name@example.com or 0712 345 678" />
          </label>
          <button className="btn secondary" style={{ alignSelf: "flex-end" }}>Find</button>
        </form>
        {found ? (
          <div className="stack">
            <p><strong>{found.display_name}</strong> <span className="muted">{found.email ?? displayPhone(found.phone)}</span></p>
            <label>
              Role
              <select value={role} onChange={(e) => setRole(e.target.value)}>
                {ASSIGNABLE.map((r) => <option key={r.value} value={r.value}>{r.label}: {r.hint}</option>)}
              </select>
            </label>
            <button className="btn" disabled={busy || found.id === admin.userId} onClick={() => void assign()}>
              {busy ? "Saving…" : "Give access"}
            </button>
          </div>
        ) : null}
      </div>
    </>
  );
}
