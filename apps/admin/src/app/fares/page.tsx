"use client";

import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { formatDateTime } from "@/lib/format";
import { useAdmin } from "@/components/AdminGate";

type Rule = {
  country_code: string; vehicle_class: "car" | "motorbike" | "tuktuk"; currency: string;
  base_minor: number; per_km_minor: number; per_minute_minor: number; minimum_minor: number;
  night_percent: number; average_kmh: number; active: boolean; updated_at: string;
};
type Draft = { base: string; perKm: string; perMinute: string; minimum: string; night: string; active: boolean };

const CLASS_LABELS: Record<Rule["vehicle_class"], string> = { car: "Taxi (car)", motorbike: "Boda boda", tuktuk: "Tuk-tuk" };
const ORDER: Rule["vehicle_class"][] = ["motorbike", "tuktuk", "car"];
const EXAMPLE_KM = 5;

const shillings = (minor: number) => String(minor / 100);
const toMinor = (text: string) => {
  const n = Number(text.replace(/,/g, "").trim());
  return Number.isFinite(n) && n >= 0 && text.trim() !== "" ? Math.round(n * 100) : null;
};
const money = (minor: number, currency: string) => `${currency} ${(minor / 100).toLocaleString("en-KE", { maximumFractionDigits: 0 })}`;

// The same sum the database uses: base + distance + time, at least the minimum, night extra, nearest 10 shillings.
function exampleFare(d: Draft, kmh: number, night: boolean): number | null {
  const [base, perKm, perMinute, minimum] = [d.base, d.perKm, d.perMinute, d.minimum].map(toMinor);
  const pct = Number(d.night);
  if (base == null || perKm == null || perMinute == null || minimum == null || !Number.isInteger(pct)) return null;
  const minutes = (EXAMPLE_KM / kmh) * 60;
  const raw = Math.max(base + perKm * EXAMPLE_KM + perMinute * minutes, minimum) * (100 + (night ? pct : 0)) / 100;
  return Math.round(raw / 1000) * 1000;
}

const draftOf = (r: Rule): Draft => ({
  base: shillings(r.base_minor), perKm: shillings(r.per_km_minor), perMinute: shillings(r.per_minute_minor),
  minimum: shillings(r.minimum_minor), night: String(r.night_percent), active: r.active,
});

// Fares for taxis, boda bodas and tuk-tuks. Passengers see an estimated price before they request a ride,
// worked out from these numbers. Only the platform owner and administrators can change them; every change is audited.
export default function Fares() {
  const admin = useAdmin();
  const canEdit = admin.role === "platform_owner" || admin.role === "admin";
  const [rules, setRules] = useState<Rule[] | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error: e } = await supabase!
      .from("fare_rules")
      .select("country_code, vehicle_class, currency, base_minor, per_km_minor, per_minute_minor, minimum_minor, night_percent, average_kmh, active, updated_at")
      .eq("country_code", "KE");
    if (e) return setError(e.message);
    const list = (data as Rule[]).sort((a, b) => ORDER.indexOf(a.vehicle_class) - ORDER.indexOf(b.vehicle_class));
    setRules(list);
    setDrafts(Object.fromEntries(list.map((r) => [r.vehicle_class, draftOf(r)])));
  }, []);

  useEffect(() => { void load(); }, [load]);

  const edit = (cls: string, patch: Partial<Draft>) => setDrafts((all) => ({ ...all, [cls]: { ...all[cls], ...patch } }));

  const save = async (r: Rule) => {
    const d = drafts[r.vehicle_class];
    const [base, perKm, perMinute, minimum] = [d.base, d.perKm, d.perMinute, d.minimum].map(toMinor);
    const night = Number(d.night);
    if (base == null || perKm == null || perMinute == null || minimum == null) return setError("Enter amounts in shillings, like 50 or 25.50.");
    if (!Number.isInteger(night) || night < 0 || night > 100) return setError("The night extra must be a whole percentage from 0 to 100.");
    setBusy(r.vehicle_class);
    setError(null);
    setNotice(null);
    const { error: e } = await supabase!.rpc("set_fare_rule", {
      p_country: r.country_code, p_class: r.vehicle_class, p_base_minor: base, p_per_km_minor: perKm,
      p_per_minute_minor: perMinute, p_minimum_minor: minimum, p_night_percent: night, p_active: d.active,
    });
    setBusy(null);
    if (e) return setError(e.message);
    setNotice(`${CLASS_LABELS[r.vehicle_class]} fares saved. New requests use them straight away; rides already requested keep their price.`);
    await load();
  };

  return (
    <>
      <h1>Fares</h1>
      <p className="muted">
        The price guide for taxis, boda bodas and tuk-tuks in Kenya, in shillings. Before a passenger asks for a ride, the app
        shows an estimate worked out from these rates (drivers can still agree another price): the starting charge, plus a charge per kilometre and per minute, never less than
        the minimum, with the night extra from 10 pm to 5 am. Fares are rounded to the nearest 10 shillings.
        {canEdit ? " Changes are recorded in the audit log." : " Only the platform owner and administrators can change them."}
      </p>
      {notice ? <p className="notice">{notice}</p> : null}
      {error ? <p className="error">{error}</p> : null}
      {!rules && !error ? <p className="muted">Loading…</p> : null}

      {rules ? (
        <div className="stack">
          {rules.map((r) => {
            const d = drafts[r.vehicle_class];
            if (!d) return null;
            const day = exampleFare(d, r.average_kmh, false);
            const nightFare = exampleFare(d, r.average_kmh, true);
            const field = (label: string, key: keyof Omit<Draft, "active">, suffix: string) => (
              <label style={{ flex: "1 1 140px" }}>
                {label}
                <input inputMode="decimal" value={d[key]} disabled={!canEdit} aria-describedby={`${r.vehicle_class}-example`}
                  onChange={(e) => edit(r.vehicle_class, { [key]: e.target.value })} />
                <span className="muted small">{suffix}</span>
              </label>
            );
            return (
              <section key={r.vehicle_class} className="card">
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <h2 style={{ margin: 0 }}>{CLASS_LABELS[r.vehicle_class]}</h2>
                  <span className={`tag ${r.active ? "success" : "warning"}`}>{r.active ? "Available" : "Switched off"}</span>
                </div>
                <div className="row" style={{ alignItems: "flex-start", marginTop: 12 }}>
                  {field("Starting charge", "base", r.currency)}
                  {field("Per kilometre", "perKm", r.currency)}
                  {field("Per minute", "perMinute", r.currency)}
                  {field("Minimum fare", "minimum", r.currency)}
                  {field("Night extra", "night", "% from 10 pm to 5 am")}
                </div>
                <p id={`${r.vehicle_class}-example`} className="muted small">
                  {day != null && nightFare != null
                    ? `A ${EXAMPLE_KM} km trip by road (about ${Math.round((EXAMPLE_KM / r.average_kmh) * 60)} min): ${money(day, r.currency)} by day, ${money(nightFare, r.currency)} at night.`
                    : "Enter every amount to see an example fare."}
                  {` Last changed ${formatDateTime(r.updated_at)}.`}
                </p>
                {canEdit ? (
                  <div className="row">
                    <label className="row" style={{ gap: 8 }}>
                      <input type="checkbox" checked={d.active} onChange={(e) => edit(r.vehicle_class, { active: e.target.checked })} />
                      Passengers can request this type
                    </label>
                    <button className="btn" disabled={busy === r.vehicle_class} onClick={() => void save(r)}>
                      {busy === r.vehicle_class ? "Saving…" : "Save"}
                    </button>
                  </div>
                ) : null}
              </section>
            );
          })}
        </div>
      ) : null}
    </>
  );
}
