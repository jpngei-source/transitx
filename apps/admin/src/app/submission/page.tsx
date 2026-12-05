"use client";

import { Fragment, Suspense, useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { BADGE_LABELS, CAPABILITY_LABELS, displayPhone, formatDate, formatDateTime } from "@/lib/format";
import { useAdmin, useAttentionCounts } from "@/components/AdminGate";
import { Icon } from "@/components/Icon";
import { PageHead } from "@/components/Page";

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
  const attention = useAttentionCounts();
  const id = useSearchParams().get("id");
  const [viewing, setViewing] = useState<{ label: string; doc: Doc } | null>(null);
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
    attention.refresh();
    await load();
  };

  if (error && !sub) return <><PageHead title="Verification" back={BACK} /><p className="error">{error}</p></>;
  if (!sub) return <p className="muted">Loading…</p>;

  const own = sub.user_id === admin.userId;
  const missing = reqs.filter((r) => r.mandatory && !docs.some((d) => d.document_type === r.document_type));
  const extra = docs.filter((d) => !reqs.some((r) => r.document_type === d.document_type));

  const provided = reqs.filter((r) => docs.some((d) => d.document_type === r.document_type)).length;

  return (
    <>
      <PageHead
        back={BACK}
        title={sub.user?.display_name ?? "Unknown"}
        intro={<><StatusTag status={sub.status} /> {CAPABILITY_LABELS[sub.capability] ?? sub.capability} · submitted {formatDateTime(sub.submitted_at)}</>}
      />
      {done ? <p className="notice">{done}</p> : null}
      {viewing ? <Viewer label={viewing.label} doc={viewing.doc} onClose={() => setViewing(null)} /> : null}

      <div className="grid2">
        <section aria-label="Documents">
          <h2 style={{ marginTop: 0 }}>Documents <span className="muted small" style={{ fontWeight: 500 }}>{provided} of {reqs.length} provided</span></h2>
          <div className="docs">
            {reqs.map((r) => {
              const d = docs.find((x) => x.document_type === r.document_type);
              return <DocumentCard key={r.document_type} label={r.label} mandatory={r.mandatory} doc={d} onOpen={(doc) => setViewing({ label: r.label, doc })} />;
            })}
            {extra.map((d) => (
              <DocumentCard key={d.document_type} label={d.document_type} mandatory={false} doc={d} onOpen={(doc) => setViewing({ label: d.document_type, doc })} />
            ))}
          </div>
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

          <div className="card decision">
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
                <ul className="checklist">
                  {reqs.filter((r) => r.mandatory).map((r) => {
                    const has = docs.some((d) => d.document_type === r.document_type);
                    return (
                      <li key={r.document_type}>
                        <span className={has ? "ok" : "no"}><Icon name={has ? "check" : "x"} size={16} /></span>
                        {r.label}{has ? "" : " (missing)"}
                      </li>
                    );
                  })}
                </ul>
                {missing.length ? <p className="error">Approval needs every required document. Reject with a reason so the person knows what to add.</p> : null}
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

type FileKind = "image" | "pdf" | "heic";
const kindOf = (path: string): FileKind => {
  const p = path.toLowerCase();
  return p.endsWith(".pdf") ? "pdf" : p.endsWith(".heic") ? "heic" : "image";
};

function DocumentCard({ label, mandatory, doc, onOpen }: { label: string; mandatory: boolean; doc?: Doc; onOpen: (d: Doc) => void }) {
  const [broken, setBroken] = useState(false);
  const kind = doc ? kindOf(doc.storage_path) : "image";
  return (
    <article className="card doc">
      <header>
        <div>
          <strong>{label}</strong>
          <div className="muted small">
            {doc ? `Uploaded ${formatDateTime(doc.uploaded_at)}` : mandatory ? "Required" : "Optional"}
            {doc?.expires_on ? ` · expires ${formatDate(doc.expires_on)}` : ""}
          </div>
        </div>
        {doc && !broken ? <span className="tag success plain">Added</span> : !doc && mandatory ? <span className="tag warning plain">Missing</span> : null}
      </header>
      {!doc ? (
        <div className={`missingbox${mandatory ? " required" : ""}`}>{mandatory ? "Not provided yet" : "Not provided (optional)"}</div>
      ) : !doc.url ? (
        <div className="missingbox broken">This file couldn&apos;t be loaded. Refresh the page; links last 10 minutes.</div>
      ) : broken ? (
        <div className="missingbox broken">This photo didn&apos;t upload properly (the file is empty). Reject and ask the person to take it again.</div>
      ) : kind === "heic" ? (
        <div className="missingbox">This is an iPhone HEIC photo, which most browsers can&apos;t show. Download it to view.</div>
      ) : (
        <button type="button" className="thumb" onClick={() => onOpen(doc)} aria-label={`View ${label}`}>
          {kind === "pdf" ? (
            <span className="pdf"><Icon name="file" size={40} />PDF document<span className="small muted">Click to read</span></span>
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={doc.url} alt={label} onLoad={(e) => { if (e.currentTarget.naturalWidth === 0) setBroken(true); }} onError={() => setBroken(true)} />
          )}
        </button>
      )}
      {doc?.url && !broken ? (
        <footer>
          {kind !== "heic" ? <button className="btn small secondary" onClick={() => onOpen(doc)}><Icon name="zoomIn" size={16} />View</button> : null}
          <a className="btn small quiet" href={`${doc.url}&download=`}><Icon name="download" size={16} />Download</a>
        </footer>
      ) : null}
    </article>
  );
}

// Full-screen viewer inside the page (no new tab): zoom and rotate photos, read PDFs.
function Viewer({ label, doc, onClose }: { label: string; doc: Doc; onClose: () => void }) {
  const [zoom, setZoom] = useState(1);
  const [turn, setTurn] = useState(0);
  const pdf = kindOf(doc.storage_path) === "pdf";
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (!pdf && (e.key === "+" || e.key === "=")) setZoom((z) => Math.min(4, z + 0.25));
      if (!pdf && e.key === "-") setZoom((z) => Math.max(0.5, z - 0.25));
      if (!pdf && e.key.toLowerCase() === "r") setTurn((t) => t + 90);
    };
    window.addEventListener("keydown", key);
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", key); document.body.style.overflow = ""; };
  }, [onClose, pdf]);
  return (
    <div className="viewer" role="dialog" aria-modal="true" aria-label={label}>
      <div className="bar">
        <strong>{label}</strong>
        {!pdf ? (
          <>
            <button onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))} aria-label="Zoom out"><Icon name="zoomOut" size={18} /></button>
            <span className="small" style={{ minWidth: 44, textAlign: "center" }}>{Math.round(zoom * 100)}%</span>
            <button onClick={() => setZoom((z) => Math.min(4, z + 0.25))} aria-label="Zoom in"><Icon name="zoomIn" size={18} /></button>
            <button onClick={() => setTurn((t) => t + 90)}><Icon name="rotate" size={18} />Rotate</button>
          </>
        ) : null}
        <a href={`${doc.url}&download=`}><Icon name="download" size={18} />Download</a>
        <button onClick={onClose} aria-label="Close"><Icon name="close" size={18} />Close</button>
      </div>
      <div className="stage" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        {pdf ? (
          <iframe src={doc.url} title={label} />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={doc.url} alt={label} style={{ transform: `scale(${zoom}) rotate(${turn}deg)` }} />
        )}
      </div>
    </div>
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

const BACK = { href: "/verification/", label: "Verifications" };

/** KDA123A shown as KDA 123A. */
function formatPlate(plate: string) {
  return /^K[A-Z]{2}\d{3}[A-Z]?$/.test(plate) ? `${plate.slice(0, 3)} ${plate.slice(3)}` : plate;
}
