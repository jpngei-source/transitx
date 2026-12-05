"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Empty, PageHead } from "@/components/Page";
import { supabase } from "@/lib/supabase";
import { CAPABILITY_LABELS, displayPhone, formatDateTime } from "@/lib/format";
import { useAdmin } from "@/components/AdminGate";

type Row = {
  id: string;
  capability: string;
  status: string;
  submitted_at: string | null;
  reviewed_at: string | null;
  rejection_reason: string | null;
  user: { display_name: string; phone: string | null; email: string | null } | null;
};

type View = "pending" | "decided";

export default function Queue() {
  const admin = useAdmin();
  const router = useRouter();
  const [view, setView] = useState<View>("pending");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setRows(null);
    setError(null);
    const q = supabase!
      .from("verification_submissions")
      .select("id, capability, status, submitted_at, reviewed_at, rejection_reason, user:profiles!verification_submissions_user_id_fkey(display_name, phone, email)");
    const query = view === "pending"
      ? q.eq("status", "pending").order("submitted_at", { ascending: true }).limit(200)
      : q.in("status", ["approved", "rejected"]).order("reviewed_at", { ascending: false }).limit(100);
    void query.then(({ data, error: e }) => {
      if (cancelled) return;
      if (e) setError(e.message);
      else setRows(data as unknown as Row[]);
    });
    return () => { cancelled = true; };
  }, [view]);

  if (admin.role === "support") {
    return <p className="notice">Support accounts don't review verifications. Ask the platform owner if you need reviewer access.</p>;
  }

  return (
    <>
      <PageHead title="Verifications" intro="People waiting for their documents to be checked, oldest first. Open one to see the documents and approve or reject." />
      <div className="tabs" role="group" aria-label="Show">
        <button aria-pressed={view === "pending"} onClick={() => setView("pending")}>Waiting for review</button>
        <button aria-pressed={view === "decided"} onClick={() => setView("decided")}>Recently decided</button>
      </div>
      {error ? <p className="error">{error}</p> : null}
      {!rows && !error ? <p className="muted">Loading…</p> : null}
      {rows ? (
        rows.length === 0 ? (
          <Empty title={view === "pending" ? "All caught up" : "No decisions yet"}
            hint={view === "pending" ? "Nothing is waiting for review. New submissions appear here as soon as people send them." : undefined} />
        ) : (
          <table>
            <thead>
              <tr>
                <th>Person</th>
                <th>Check</th>
                <th>{view === "pending" ? "Submitted" : "Decided"}</th>
                {view === "decided" ? <th>Result</th> : null}
                <th aria-label="Open" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="clickable" onClick={() => router.push(`/submission/?id=${r.id}`)}>
                  <td>
                    <strong>{r.user?.display_name ?? "Unknown"}</strong>
                    <span className="sub">{r.user?.phone ? displayPhone(r.user.phone) : r.user?.email ?? ""}</span>
                  </td>
                  <td>{CAPABILITY_LABELS[r.capability] ?? r.capability}</td>
                  <td>{formatDateTime(view === "pending" ? r.submitted_at : r.reviewed_at)}</td>
                  {view === "decided" ? (
                    <td>
                      <span className={`tag ${r.status === "approved" ? "success" : "danger"}`}>
                        {r.status === "approved" ? "Approved" : "Rejected"}
                      </span>
                    </td>
                  ) : null}
                  <td style={{ textAlign: "right" }}>
                    <a className={`btn small ${view === "pending" ? "" : "secondary"}`} href={`/submission/?id=${r.id}`}
                      onClick={(e) => { e.preventDefault(); e.stopPropagation(); router.push(`/submission/?id=${r.id}`); }}>
                      {view === "pending" ? "Review" : "View"}
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )
      ) : null}
    </>
  );
}
