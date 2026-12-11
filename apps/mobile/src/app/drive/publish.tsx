import { useCallback, useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import { Button, ChipGroup, Field, Loading, Notice, Screen } from "../../components/ui";
import { PlacePicker } from "../../components/PlacePicker";
import { NumberStepper } from "../../components/NumberStepper";
import { useAuth } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import { supabase } from "../../lib/supabase";
import { usePlaces } from "../../lib/places";
import {
  dayLabel, formatMoney, kenyaDateTime, parseMoney, parseTime, routeCoordinates, routeLengthM, upcomingDays, type Place,
} from "../../lib/rides";
import { space, type, useColors } from "../../theme/tokens";
import { isRestricted } from "../../lib/fees";

type Vehicle = { id: string; make: string; model: string; colour: string; seats: number };
type Range = { min_minor: number; max_minor: number; suggested_minor: number; currency: string };

const MAX_STOPS = 5;

export default function PublishJourney() {
  const c = useColors();
  const { t, language } = useI18n();
  const { session } = useAuth();
  const { places, failed: placesFailed, reload } = usePlaces();
  const [vehicles, setVehicles] = useState<Vehicle[] | null>(null);
  const [from, setFrom] = useState<Place | null>(null);
  const [to, setTo] = useState<Place | null>(null);
  const [stops, setStops] = useState<(Place | null)[]>([]);
  const days = useMemo(() => upcomingDays(new Date(), 14), []);
  const [day, setDay] = useState(days[0]);
  const [time, setTime] = useState("");
  const [vehicleId, setVehicleId] = useState<string | null>(null);
  const [seats, setSeats] = useState<number | null>(null);
  const [range, setRange] = useState<Range | null>(null);
  const [amount, setAmount] = useState("");
  const [notes, setNotes] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const loadVehicles = useCallback(async () => {
    if (!supabase || !session) return;
    const { data, error } = await supabase
      .from("vehicles").select("id, make, model, colour, seats").eq("owner_id", session.user.id).eq("active", true).not("category", "in", "(light_truck,lorry,trailer,matatu,bus)").order("created_at");
    if (error) return setFailure(t.common.error);
    const list = data as Vehicle[];
    setVehicles(list);
    setVehicleId((current) => current ?? list[0]?.id ?? null);
  }, [session, t]);

  useFocusEffect(useCallback(() => { void loadVehicles(); }, [loadVehicles]));

  const vehicle = vehicles?.find((v) => v.id === vehicleId) ?? null;
  const points = [from, ...stops, to].filter((p): p is Place => p !== null);
  const complete = from !== null && to !== null;
  const distance = complete ? Math.round(routeLengthM(points)) : 0;

  // Suggested contribution for this distance, from the server's pricing rules.
  useEffect(() => {
    if (!supabase || !complete || distance < 1000) return setRange(null);
    let active = true;
    void supabase.rpc("suggested_contribution", { p_distance_m: distance }).then(({ data }) => {
      const r = (data as Range[] | null)?.[0];
      if (!active || !r) return;
      setRange(r);
      setAmount((a) => (a.trim() ? a : String(r.suggested_minor / 100)));
    });
    return () => { active = false; };
  }, [complete, distance]);

  useEffect(() => {
    if (vehicle && (seats === null || seats > vehicle.seats)) setSeats(Math.min(3, vehicle.seats));
  }, [vehicle, seats]);

  const publish = async () => {
    const e: Record<string, string> = {};
    if (!from) e.from = t.drive.required;
    if (!to) e.to = t.drive.required;
    if (from && to && from.id === to.id) e.to = t.drive.samePlace;
    const hhmm = parseTime(time);
    if (!hhmm) e.time = t.drive.timeInvalid;
    else if (kenyaDateTime(day, hhmm).getTime() < Date.now() + 30 * 60_000) e.time = t.drive.tooSoon;
    if (!vehicle) e.vehicle = t.drive.needVehicle;
    const minor = parseMoney(amount);
    if (range && (minor === null || minor < range.min_minor || minor > range.max_minor)) {
      e.amount = t.drive.contributionInvalid(formatMoney(range.min_minor), formatMoney(range.max_minor));
    } else if (minor === null) e.amount = t.drive.required;
    setErrors(e);
    if (Object.keys(e).length || !from || !to || !hhmm || !vehicle || minor === null) return;

    setBusy(true);
    setFailure(null);
    const { data, error } = await supabase!.rpc("publish_journey", {
      p_vehicle: vehicle.id,
      p_origin_name: from.name, p_origin_lat: from.lat, p_origin_lng: from.lng,
      p_destination_name: to.name, p_destination_lat: to.lat, p_destination_lng: to.lng,
      p_departs_at: kenyaDateTime(day, hhmm).toISOString(),
      p_seats: seats ?? 1,
      p_price_per_seat_minor: minor,
      p_route: points.length > 2 ? routeCoordinates(points) : null,
      p_notes: notes.trim() || null,
    });
    setBusy(false);
    // The database's messages are written for people (for example a clash with another journey).
    if (error) return setFailure(error.message || t.common.error);
    router.replace({ pathname: "/drive/journey/[id]", params: { id: data as string, published: "1" } });
  };

  if (!session) return <Screen><Notice>{t.common.signInRequired}</Notice></Screen>;
  if (placesFailed) {
    return (
      <Screen>
        <Notice tone="danger">{t.common.error}</Notice>
        <Button label={t.common.retry} onPress={reload} />
      </Screen>
    );
  }
  if (!places || !vehicles) return <Loading />;

  const used = points.map((p) => p.id);

  return (
    <Screen>
      <PlacePicker label={t.drive.from} value={from} onChange={setFrom} places={places} exclude={used} />
      {errors.from ? <FieldError text={errors.from} /> : null}

      <Text style={[type.small, { color: c.textSoft, fontWeight: "600", marginBottom: space.xs }]}>{t.drive.stops}</Text>
      <Text style={[type.small, { color: c.textMuted, marginBottom: space.md }]}>{t.drive.stopsHelp}</Text>
      {stops.map((s, i) => (
        <PlacePicker
          key={i}
          label={`${i + 1}.`}
          value={s}
          places={places}
          exclude={used}
          onChange={(p) => setStops((all) => all.map((x, j) => (j === i ? p : x)))}
          onRemove={() => setStops((all) => all.filter((_, j) => j !== i))}
        />
      ))}
      {stops.length < MAX_STOPS && !stops.includes(null) ? (
        <View style={{ marginBottom: space.lg }}>
          <Button variant="quiet" label={`+ ${t.drive.addStop}`} onPress={() => setStops((all) => [...all, null])} />
        </View>
      ) : null}

      <PlacePicker label={t.drive.to} value={to} onChange={setTo} places={places} exclude={used} />
      {errors.to ? <FieldError text={errors.to} /> : null}
      {complete && distance >= 1000 ? (
        <Text style={[type.small, { color: c.textMuted, marginTop: -space.sm, marginBottom: space.lg }]}>
          {t.drive.distance(Math.round(distance / 1000))}
        </Text>
      ) : null}

      <ChipGroup<string>
        label={t.drive.day}
        scroll
        value={day}
        onChange={setDay}
        options={days.map((d) => ({ value: d, label: dayLabel(d, language) }))}
      />
      <Field
        label={t.drive.time} help={t.drive.timeHelp} error={errors.time} placeholder="07:30"
        value={time} onChangeText={setTime} keyboardType="numbers-and-punctuation" maxLength={5}
      />

      {vehicles.length === 0 ? (
        <>
          <Notice tone="warning">{t.drive.needVehicle}</Notice>
          <View style={{ marginBottom: space.lg }}>
            <Button variant="secondary" label={t.drive.addVehicle} onPress={() => router.push("/drive/vehicles")} />
          </View>
        </>
      ) : (
        <ChipGroup<string>
          label={t.drive.vehicle}
          value={vehicleId}
          onChange={setVehicleId}
          options={vehicles.map((v) => ({ value: v.id, label: `${v.colour} ${v.make} ${v.model}` }))}
        />
      )}
      {vehicle ? (
        <NumberStepper label={t.drive.seatsOffered} value={seats ?? 1} onChange={setSeats} min={1} max={vehicle.seats}
          decreaseLabel={t.travel.fewerSeats} increaseLabel={t.travel.moreSeats} />
      ) : null}

      <Field
        label={t.drive.contribution}
        help={range ? t.drive.contributionHelp(formatMoney(range.min_minor), formatMoney(range.max_minor)) : undefined}
        error={errors.amount}
        value={amount}
        onChangeText={setAmount}
        keyboardType="decimal-pad"
        placeholder={range ? String(range.suggested_minor / 100) : ""}
      />
      <Field
        label={t.drive.notes} placeholder={t.drive.notesPlaceholder} value={notes} onChangeText={setNotes}
        multiline maxLength={500}
      />

      <Notice>{t.drive.payNote}</Notice>
      {failure ? <Notice tone="danger">{failure}</Notice> : null}
      {failure && isRestricted(failure) ? <Button variant="quiet" label={t.standing.seeStanding} onPress={() => router.push("/standing")} /> : null}
      <Button label={t.drive.publish} loading={busy} disabled={vehicles.length === 0} onPress={() => void publish()} />
    </Screen>
  );
}

function FieldError({ text }: { text: string }) {
  const c = useColors();
  return <Text accessibilityLiveRegion="polite" style={[type.small, { color: c.danger, marginTop: -space.md, marginBottom: space.lg }]}>{text}</Text>;
}
