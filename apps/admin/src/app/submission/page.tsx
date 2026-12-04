"use client";

import Link from "next/link";
import { Fragment, Suspense, useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { BADGE_LABELS, CAPABILITY_LABELS, displayPhone, formatDate, formatDateTime } from "@/lib/format";
import { useAdmin } from "@/components/AdminGate";

type Submission = {
  id: string; user_id: string; country_code: string; capability: string; status: string;
  submitted_at: string | null; reviewed_at: string | null; rejection_reason: string | null; expires_at: string | null;
  user: { display_name: string; phone: string | null; email: string | null; created_at: string } | null;
};
type Requirement = { document_type: string; label: string; mandatory: boolean; has_expiry: boolean; sort_order: number };
type Vehicle = { category: string; make: string; model: string; colour: string; plate: string; seats: number; year: number | null; active: boolean };
type Doc = { document_type: string; storage_path: string; expires_on: string | null; uploaded_at: string; url?: string };

export default function SubmissionPage() {
  return (
    <Suspense fallback={<p className="muted">Loading…</p>}>
      <SubmissionDetail />
    </Suspense>
  );
}

function SubmissionDetail() {
  const admin = useAdmin();
  const id = useSearchParams().get("id");
  const [sub, setSub] = useState<Submission | null>(null);
  const [reqs, setReqs] = useState<Requirement[]>([]);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [badge, setBadge] = useState<string | null>(null);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [expiry, setExpiry] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!id) return setError("No submission was chosen.");
    const db = supabase!;
    const s = await db
      .from("verification_submissions")
      .select("id, user_id, country_code, capability, status, submitted_at, reviewed_at, rejection_reason, expires_at, user:profiles!verification_submissions_user_id_fkey(display_name, phone, email, created_at)")
      .eq("id", id)
      .maybeSingle();
    if (s.error) return setError(s.error.message);
    if (!s.data) return setError("Submission not found, or you don't have access to it.");
    const submission = s.data as unknown as Submission;
    const [r, d, b, v] = await Promise.all([
      db.from("verification_requirements").select("document_type, label, mandatory, has_expiry, sort_order")
        .eq("country_code", submission.country_code).eq("capability", submission.capability).order("sort_order"),
      db.from("verification_documents").select("document_type, storage_path, expires_on, uploaded_at").eq("submission_id", id),
      db.rpc("trust_badge", { p_user: submission.user_id }),
      db.from("vehicles").select("category, make, model, colour, plate, seats, year, active")
        .eq("owner_id", submission.user_id).order("created_at"),
    ]);
    if (r.error || d.error) return setError((r.error ?? d.error)!.message);
    let documents = d.data as Doc[];
    if (documents.length) {
      // Short-lived links: they stop working after 10 minutes.
      const signed = await db.storage.from("verification-documents").createSignedUrls(documents.map((x) => x.storage_path), 600);
      if (!signed.error) {
        const byPath = new Map(signed.data.map((x) => [x.path, x.signedUrl]));
        documents = documents.map((x) => ({ ...x, url: byPath.get(x.storage_path) ?? undefined }));
      }
    }
    setSub(submission);
    setReqs(r.data as Requirement[]);
    setDocs(documents);
    setBadge((b.data as string | null) ?? null);
    setVehicles((v.data as Vehicle[] | null) ?? []);
    const earliest = documents.map((x) => x.expires_on).filter(Boolean).sort()[0];
    setExpiry(earliest ? earliest.slice(0, 10) : "");
  }, [id]);

  useEffect(() => { void load(); }, [load]);

  const decide = async (approve: boolean) => {
    if (!sub) return;
    if (!approve && !reason.trim()) return setError("Write a reason the person can act on before rejecting.");
    setBusy(true);
    setError(null);
    const { error: e } = await supabase!.rpc("review_submission", {
      p_submission: sub.id,
      p_approve: approve,
      p_reason: approve ? null : reason.trim(),
      p_expires_at: approve && expiry ? new Date(`${expiry}T23:59:59+03:00`).toISOString() : null,
    });
    setBusy(false);
    if (e) return setError(e.message);
    setDone(approve ? "Approved. The person's trust badge has been updated." : "Rejected. The person will see your reason in the app.");
    await load();
  };

  if (error && !sub) return <><BackLink /><p className="error">{error}</p></>;
  if (!sub) return <p className="muted">Loading…</p>;

  const own = sub.user_id === admin.userId;
  const missing = reqs.filter((r) => r.mandatory && !docs.some((d) => d.document_type === r.document_type));
  const extra = docs.filter((d) => !reqs.some((r) => r.document_type === d.document_type));

  return (
    <>
      <BackLink />
      <h1>{CAPABILITY_LABELS[sub.capability] ?? sub.capability}: {sub.user?.display_name ?? "Unknown"}</h1>
      <p className="muted">
        <StatusTag status={sub.status} /> Submitted {formatDateTime(sub.submitted_at)}
      </p>
      {done ? <p className="notice">{done}</p> : null}

      <div className="grid2">
        <section className="docs" aria-label="Documents">
          {reqs.map((r) => {
            const d = docs.find((x) => x.document_type === r.document_type);
            return <DocumentCard key={r.document_type} label={r.label} mandatory={r.mandatory} doc={d} />;
          })}
          {extra.map((d) => <DocumentCard key={d.document_type} label={d.document_type} mandatory={false} doc={d} />)}
        </section>

        <aside className="stack" style={{ margin: 0 }}>
          <div className="card">
            <h2 style={{ marginTop: 0 }}>Person</h2>
            <dl className="facts">
              <dt>Name</dt><dd>{sub.user?.display_name ?? "—"}</dd>
              <dt>Phone</dt><dd>{displayPhone(sub.user?.phone)}</dd>
              <dt>Email</dt><dd>{sub.user?.email ?? "—"}</dd>
              <dt>Joined</dt><dd>{formatDate(sub.user?.created_at)}</dd>
              <dt>Trust badge</dt><dd>{badge ? BADGE_LABELS[badge] ?? badge : "—"}</dd>
            </dl>
          </div>

          {sub.capability === "share_private_journeys" || vehicles.length ? (
            <div className="card">
              <h2 style={{ marginTop: 0 }}>Vehicles</h2>
              {vehicles.length === 0 ? (
                <p className="muted small">No vehicle added yet. The person adds their car in the app before offering rides.</p>
              ) : (
                <>
                  <p className="muted small">Check each plate against the logbook and insurance certificate.</p>
                  <dl className="facts">
                    {vehicles.map((x) => (
                      <Fragment key={x.plate}>
                        <dt>{formatPlate(x.plate)}</dt>
                        <dd>
                          {`${x.colour} ${x.make} ${x.model}${x.year ? ` (${x.year})` : ""}, ${x.seats} passenger seat${x.seats === 1 ? "" : "s"}`}
                          {x.active ? "" : " · not in use"}
                        </dd>
                      </Fragment>
                    ))}
                  </dl>
                </>
              )}
            </div>
          ) : null}

          <div className="card">
            <h2 style={{ marginTop: 0 }}>Decision</h2>
            {sub.status !== "pending" ? (
              <dl className="facts">
                <dt>Result</dt><dd><StatusTag status={sub.status} /></dd>
                <dt>Decided</dt><dd>{formatDateTime(sub.reviewed_at)}</dd>
                {sub.expires_at ? <><dt>Valid until</dt><dd>{formatDate(sub.expires_at)}</dd></> : null}
                {sub.rejection_reason ? <><dt>Reason</dt><dd>{sub.rejection_reason}</dd></> : null}
              </dl>
            ) : own ? (
              <p className="muted">This is your own submission. Another reviewer has to decide it.</p>
            ) : (
              <div className="stack" style={{ margin: 0 }}>
                <p className="muted small">
                  Check that each document is clear, belongs to this person, matches their name and has not expired.
                </p>
                {missing.length ? <p className="error">Missing: {missing.map((m) => m.label).join(", ")}</p> : null}
                <label>
                  Approval valid until
                  <input type="date" value={expiry} onChange={(e) => setExpiry(e.target.value)} />
                  <span className="muted small" style={{ fontWeight: 400 }}>
                    Defaults to the earliest document expiry. Leave empty if it never expires.
                  </span>
                </label>
                <button className="btn success" disabled={busy || missing.length > 0} onClick={() => void decide(true)}>Approve</button>
                <label>
                  Reason for rejection
                  <textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)}
                    placeholder="For example: the licence photo is blurred. Please retake it in good light." />
                </label>
                <button className="btn danger" disabled={busy} onClick={() => void decide(false)}>Reject</button>
                {error ? <p className="error">{error}</p> : null}
              </div>
            )}
          </div>
        </aside>
      </div>
    </>
  );
}

function DocumentCard({ label, mandatory, doc }: { label: string; mandatory: boolean; doc?: Doc }) {
  const isPdf = doc?.storage_path.toLowerCase().endsWith(".pdf");
  return (
    <article className="card doc">
      <header>
        <strong>{label}</strong>
        <span className="muted small">
          {doc ? `Uploaded ${formatDateTime(doc.uploaded_at)}${doc.expires_on ? ` · expires ${formatDate(doc.expires_on)}` : ""}` : mandatory ? "" : "Optional"}
        </span>
      </header>
      {!doc ? (
        <p className={mandatory ? "missing" : "muted"}>{mandatory ? "Not provided" : "Not provided (optional)"}</p>
      ) : !doc.url ? (
        <p className="error">This file couldn't be loaded.</p>
      ) : isPdf ? (
        <a className="btn secondary" href={doc.url} target="_blank" rel="noreferrer">Open PDF</a>
      ) : (
        <a href={doc.url} target="_blank" rel="noreferrer" title="Open full size">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={doc.url} alt={label} />
        </a>
      )}
    </article>
  );
}

function StatusTag({ status }: { status: string }) {
  const map: Record<string, [string, string]> = {
    pending: ["Waiting for review", "warning"], approved: ["Approved", "success"], rejected: ["Rejected", "danger"],
    draft: ["Draft", ""], expired: ["Expired", "warning"],
  };
  const [label, tone] = map[status] ?? [status, ""];
  return <span className={`tag ${tone}`}>{label}</span>;
}

function BackLink() {
  return <p><Link href="/">← Back to the queue</Link></p>;
}

/** KDA123A shown as KDA 123A. */
function formatPlate(plate: string) {
  return /^K[A-Z]{2}\d{3}[A-Z]?$/.test(plate) ? `${plate.slice(0, 3)} ${plate.slice(3)}` : plate;
}
