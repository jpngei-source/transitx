"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { displayPhone, formatDateTime } from "@/lib/format";

type Alert = {
  id: string; created_at: string; name: string; phone: string | null; role: "driver" | "passenger" | null;
  origin_name: string | null; destination_name: string | null; departs_at: string | null;
  driver_name: string | null; driver_phone: string | null; plate: string | null;
  lat: number | null; lng: number | null; located_at: string | null;
};

const REFRESH_MS = 30_000;

// Open SOS alerts. Anyone on a trip who presses SOS lands here; the person has usually also called
// 999 or 112. The safety team calls them back, then closes the alert with a note (both are audited).
export default function SafetyAlerts() {
  const [alerts, setAlerts] = useState<Alert[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error: e } = await supabase!.rpc("open_sos_alerts");
    if (e) return setError(e.message);
    setError(null);
    setAlerts(data as Alert[]);
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    const channel = supabase!
      .channel("sos-alerts")
      .on("postgres_changes", { event: "*", schema: "public", table: "sos_alerts" }, () => void load())
      .subscribe();
    return () => {
      clearInterval(timer);
      void supabase!.removeChannel(channel);
    };
  }, [load]);

  const resolve = async (id: string) => {
    setBusy(id);
    const { error: e } = await supabase!.rpc("resolve_sos", { p_alert: id, p_note: notes[id]?.trim() || null });
    setBusy(null);
    if (e) return setError(e.message);
    await load();
  };

  return (
    <>
      <h1>Safety alerts</h1>
      <p className="muted">
        Open SOS alerts, newest first. Call the person straight away. If they don&apos;t answer, call the other number
        on the trip and, if needed, the police on 999. Close an alert only once the person is safe.
      </p>
      {error ? <p className="error">{error}</p> : null}
      {!alerts && !error ? <p className="muted">Loading…</p> : null}
      {alerts ? (
        alerts.length === 0 ? (
          <div className="card empty">No open alerts.</div>
        ) : (
          <div className="stack">
            {alerts.map((a) => (
              <section key={a.id} className="card" aria-label={`Alert from ${a.name}`}>
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <strong>{a.name}{a.role ? ` · ${a.role === "driver" ? "Driver" : "Passenger"}` : ""}</strong>
                  <span className="tag danger">Raised {formatDateTime(a.created_at)}</span>
                </div>
                <dl className="facts" style={{ marginTop: 12 }}>
                  <dt>Call</dt>
                  <dd>{a.phone ? <a href={`tel:+${a.phone}`}>{displayPhone(a.phone)}</a> : "No phone number"}</dd>
                  {a.origin_name ? (<><dt>Trip</dt><dd>{a.origin_name} → {a.destination_name}, {formatDateTime(a.departs_at)}</dd></>) : null}
                  {a.driver_name && a.role !== "driver" ? (
                    <><dt>Driver</dt><dd>{a.driver_name}{a.driver_phone ? <> · <a href={`tel:+${a.driver_phone}`}>{displayPhone(a.driver_phone)}</a></> : null}</dd></>
                  ) : null}
                  {a.plate ? (<><dt>Plate</dt><dd>{a.plate}</dd></>) : null}
                  <dt>Location</dt>
                  <dd>
                    {a.lat !== null && a.lng !== null ? (
                      <>
                        <a href={`https://www.openstreetmap.org/?mlat=${a.lat}&mlon=${a.lng}#map=16/${a.lat}/${a.lng}`} target="_blank" rel="noreferrer">
                          {a.lat.toFixed(5)}, {a.lng.toFixed(5)}
                        </a>
                        <span className="muted small"> at {formatDateTime(a.located_at)}</span>
                      </>
                    ) : "Not shared"}
                  </dd>
                </dl>
                <div className="row" style={{ marginTop: 16 }}>
                  <input
                    aria-label="What happened"
                    placeholder="What happened (kept in the audit log)"
                    value={notes[a.id] ?? ""}
                    maxLength={500}
                    onChange={(e) => setNotes((n) => ({ ...n, [a.id]: e.target.value }))}
                    style={{ flex: 1, minWidth: 220 }}
                  />
                  <button className="btn" disabled={busy !== null} onClick={() => void resolve(a.id)}>
                    {busy === a.id ? "Closing…" : "Person is safe, close alert"}
                  </button>
                </div>
              </section>
            ))}
          </div>
        )
      ) : null}
    </>
  );
}
