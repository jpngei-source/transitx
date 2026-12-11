import { useCallback, useEffect, useMemo, useState } from "react";
import { router, useFocusEffect } from "expo-router";
import { Button, ChipGroup, Field, Loading, Notice, Screen } from "../../../components/ui";
import { NumberStepper } from "../../../components/NumberStepper";
import { useAuth } from "../../../auth/AuthProvider";
import { useI18n } from "../../../i18n";
import { supabase } from "../../../lib/supabase";
import { dayLabel, kenyaDateTime, parseTime, upcomingDays } from "../../../lib/rides";
import { toKenyanE164 } from "../../../lib/phone";
import { isRestricted } from "../../../lib/fees";
import { wholeNumber, type MyRoute } from "../../../lib/transit";

type Vehicle = { id: string; category: string; make: string; model: string; colour: string; plate: string; seats: number };

// Post a departure: a vehicle on a route at a time, once or every day for up to a week.
export default function PostDeparture() {
  const { t, language } = useI18n();
  const { session } = useAuth();
  const days = useMemo(() => upcomingDays(new Date(), 14), []);
  const [routes, setRoutes] = useState<MyRoute[] | null>(null);
  const [vehicles, setVehicles] = useState<Vehicle[] | null>(null);
  const [routeId, setRouteId] = useState<string | null>(null);
  const [vehicleId, setVehicleId] = useState<string | null>(null);
  const [day, setDay] = useState(days[0]);
  const [time, setTime] = useState("");
  const [repeat, setRepeat] = useState(1);
  const [seats, setSeats] = useState("");
  const [crew, setCrew] = useState("");
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!supabase || !session) return;
    const [r, v] = await Promise.all([
      supabase.rpc("my_transit_routes"),
      supabase.from("vehicles").select("id, category, make, model, colour, plate, seats").eq("owner_id", session.user.id)
        .eq("active", true).in("category", ["matatu", "bus"]).order("created_at"),
    ]);
    if (r.error || v.error) return setFailure(t.common.error);
    const active = (r.data as MyRoute[]).filter((x) => x.active);
    setRoutes(active);
    setVehicles(v.data as Vehicle[]);
    setRouteId((cur) => cur ?? active[0]?.route_id ?? null);
    setVehicleId((cur) => cur ?? (v.data as Vehicle[])[0]?.id ?? null);
  }, [session, t]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const vehicle = vehicles?.find((v) => v.id === vehicleId) ?? null;
  useEffect(() => { if (vehicle) setSeats(String(vehicle.seats)); }, [vehicle]);

  if (!session) return <Screen><Notice>{t.common.signInRequired}</Notice></Screen>;
  if (!routes || !vehicles) return failure ? <Screen><Notice tone="danger">{failure}</Notice></Screen> : <Loading />;
  const s = t.transit;

  const post = async () => {
    const e: Record<string, string> = {};
    const hhmm = parseTime(time);
    if (!hhmm) e.time = t.drive.timeInvalid;
    else if (kenyaDateTime(day, hhmm).getTime() < Date.now() + 10 * 60_000) e.time = t.drive.tooSoon;
    const n = wholeNumber(seats, vehicle?.seats ?? 0);
    if (!routeId || !vehicle || !n) e.seats = s.postInvalid;
    const phone = crew.trim() ? toKenyanE164(crew) : null;
    if (crew.trim() && !phone) e.crew = s.phoneInvalid;
    setErrors(e);
    if (Object.keys(e).length || !hhmm || !vehicle || !n) return;
    setBusy(true);
    setFailure(null);
    const { error } = await supabase!.rpc("post_transit_departures", {
      p_route: routeId, p_vehicle: vehicle.id, p_departs_at: kenyaDateTime(day, hhmm).toISOString(), p_days: repeat, p_seats: n,
      p_crew_phone: phone ? phone.replace(/^\+/, "") : null, p_note: note.trim() || null,
    });
    setBusy(false);
    if (error) return setFailure(error.message || t.common.error);
    router.back();
  };

  return (
    <Screen>
      {routes.length === 0 ? <Notice tone="warning">{s.noRoutesHint}</Notice> : (
        <ChipGroup<string> label={s.route} value={routeId} onChange={setRouteId}
          options={routes.map((r) => ({ value: r.route_id, label: s.routeLabel(r.number, r.name) }))} />
      )}
      {vehicles.length === 0 ? (
        <>
          <Notice tone="warning">{s.needVehicle}</Notice>
          <Button variant="secondary" label={s.addVehicle} onPress={() => router.push("/drive/vehicles")} />
        </>
      ) : (
        <ChipGroup<string> label={s.vehicle} value={vehicleId} onChange={setVehicleId}
          options={vehicles.map((v) => ({ value: v.id, label: `${v.make} ${v.model} · ${v.plate}` }))} />
      )}
      <ChipGroup<string> label={t.drive.day} scroll value={day} onChange={setDay}
        options={days.map((d) => ({ value: d, label: dayLabel(d, language) }))} />
      <Field label={s.time} help={t.drive.timeHelp} placeholder="06:30" value={time} onChangeText={setTime}
        keyboardType="numbers-and-punctuation" maxLength={5} error={errors.time} />
      <NumberStepper label={s.repeat} value={repeat} onChange={setRepeat} min={1} max={7} hint={s.repeatHint(repeat)}
        decreaseLabel={s.fewerDays} increaseLabel={s.moreDays} />
      {vehicle ? (
        <NumberStepper label={s.seatsOffered} hint={errors.seats ?? s.seatsOfferedHelp(vehicle.seats)}
          value={Math.min(Math.max(1, Number(seats) || 1), vehicle.seats)} onChange={(n) => setSeats(String(n))}
          min={1} max={vehicle.seats} decreaseLabel={t.travel.fewerSeats} increaseLabel={t.travel.moreSeats} />
      ) : null}
      <Field label={s.crewPhone} help={s.crewPhoneHelp} placeholder="0712 345 678" value={crew} onChangeText={setCrew}
        keyboardType="phone-pad" maxLength={16} error={errors.crew} />
      <Field label={s.note} placeholder={s.notePlaceholder} value={note} onChangeText={setNote} maxLength={200} />
      {failure ? <Notice tone="danger">{failure}</Notice> : null}
      {failure && isRestricted(failure) ? <Button variant="quiet" label={t.standing.seeStanding} onPress={() => router.push("/standing")} /> : null}
      <Button label={s.post} loading={busy} disabled={routes.length === 0 || vehicles.length === 0} onPress={() => void post()} />
    </Screen>
  );
}
