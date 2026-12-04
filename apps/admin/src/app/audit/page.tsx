"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { formatDateTime } from "@/lib/format";
import { useAdmin } from "@/components/AdminGate";

type Entry = { id: number; actor_id: string | null; action: string; entity: string; entity_id: string | null; details: Record<string, unknown>; at: string };

const ACTION_LABELS: Record<string, string> = {
  "verification.approved": "Approved a verification",
  "verification.rejected": "Rejected a verification",
  "admin.role_set": "Set an administrator role",
  "admin.removed": "Removed an administrator",
  "owner.set": "Platform owner set",
  "sos.raised": "SOS alert raised",
  "sos.resolved": "SOS alert closed",
};

// The audit log is append-only in the database: nobody, including the owner, can edit or delete it.
export default function AuditLog() {
  const admin = useAdmin();
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      const { data, error: e } = await supabase!.from("audit_log").select("*").order("id", { ascending: false }).limit(200);
      if (e) return setError(e.message);
      const rows = data as Entry[];
      const ids = new Set<string>();
      for (const r of rows) {
        if (r.actor_id) ids.add(r.actor_id);
        const subject = (r.details?.user_id as string | undefined) ?? (r.entity === "platform_admins" ? r.entity_id : null);
        if (subject) ids.add(subject);
      }
      if (ids.size) {
        const p = await supabase!.from("profiles").select("id, display_name").in("id", [...ids]);
        if (p.data) setNames(Object.fromEntries(p.data.map((x) => [x.id, x.display_name])));
      }
      setEntries(rows);
    })();
  }, []);

  if (admin.role !== "platform_owner" && admin.role !== "admin") {
    return <p className="notice">Only the platform owner and administrators can read the audit log.</p>;
  }

  const who = (id: string | null | undefined) => (id ? names[id] ?? `${id.slice(0, 8)}…` : "System");

  return (
    <>
      <h1>Audit log</h1>
      <p className="muted">Every administrative action, newest first. Entries can never be edited or deleted.</p>
      {error ? <p className="error">{error}</p> : null}
      {!entries && !error ? <p className="muted">Loading…</p> : null}
      {entries ? (
        entries.length === 0 ? (
          <div className="card empty">No actions recorded yet.</div>
        ) : (
          <table>
            <thead><tr><th>When</th><th>Who</th><th>What</th><th>Details</th></tr></thead>
            <tbody>
              {entries.map((e) => {
                const subject = (e.details?.user_id as string | undefined) ?? (e.entity === "platform_admins" ? e.entity_id : null);
                const rest = Object.fromEntries(Object.entries(e.details ?? {}).filter(([k, v]) => k !== "user_id" && v !== null));
                return (
                  <tr key={e.id}>
                    <td style={{ whiteSpace: "nowrap" }}>{formatDateTime(e.at)}</td>
                    <td>{who(e.actor_id)}</td>
                    <td>
                      {ACTION_LABELS[e.action] ?? e.action}
                      {subject ? <div className="muted small">for {who(subject)}</div> : null}
                    </td>
                    <td>{Object.keys(rest).length ? <pre className="details">{JSON.stringify(rest, null, 1)}</pre> : null}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )
      ) : null}
    </>
  );
}
