import { useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { router } from "expo-router";
import { Button, ChipGroup, Field, Loading, Notice, Screen, SectionTitle, Segmented } from "../../components/ui";
import { NumberStepper } from "../../components/NumberStepper";
import { PlacePicker } from "../../components/PlacePicker";
import { WhenPicker, resolveWhen, type When } from "../../components/WhenPicker";
import { useAuth } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import type { CargoType } from "../../i18n/en";
import { supabase } from "../../lib/supabase";
import { usePlaces } from "../../lib/places";
import { formatMoney, upcomingDays, type Place, type TimeSlot } from "../../lib/rides";
import { useWallet } from "../../lib/wallet";
import { isRestricted } from "../../lib/fees";
import { CARGO_TYPES, cargoReadyAt, parseCm, parseKg } from "../../lib/cargo";
import { space, type, useColors } from "../../theme/tokens";

const newKey = () => `cargo-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

// Move cargo: what it is, how heavy, where from and to, and when it's ready. Transporters then send prices.
// "Right now" comes first: often the load is already at the roadside and a truck with space is passing.
export default function NewCargo() {
  const c = useColors();
  const { t } = useI18n();
  const { session } = useAuth();
  const { wallet } = useWallet(session?.user.id ?? null);
  const { places, failed: placesFailed, reload } = usePlaces();
  const [cargoType, setCargoType] = useState<CargoType>("general");
  const [description, setDescription] = useState("");
  const [weight, setWeight] = useState("");
  const [size, setSize] = useState({ length: "", width: "", height: "" });
  const [loading, setLoading] = useState<"yes" | "no">("no");
  // Farm produce and building materials often travel with their owner, so say how many people ride along.
  const [travelling, setTravelling] = useState<"yes" | "no">("no");
  const [riders, setRiders] = useState(1);
  const [from, setFrom] = useState<Place | null>(null);
  const [to, setTo] = useState<Place | null>(null);
  const [note, setNote] = useState("");
  const days = useMemo(() => upcomingDays(new Date(), 14), []);
  const [when, setWhen] = useState<When>("now");
  const [day, setDay] = useState(days[1]);
  const [slot, setSlot] = useState<TimeSlot>("morning");
  const [spaceNow, setSpaceNow] = useState<number | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [key] = useState(newKey);

  // For a load waiting now, say how many trucks on the road have room for it and are heading the same way.
  const kgNow = parseKg(weight) ?? 1;
  useEffect(() => {
    setSpaceNow(null);
    if (!supabase || !session || when !== "now" || !from || !to) return;
    let live = true;
    const timer = setTimeout(() => {
      void supabase!.rpc("cargo_space_now", {
        p_pickup_lat: from.lat, p_pickup_lng: from.lng, p_dropoff_lat: to.lat, p_dropoff_lng: to.lng, p_weight_kg: kgNow,
      }).then(({ data, error }) => { if (live && !error) setSpaceNow(Number(data)); });
    }, 400);
    return () => { live = false; clearTimeout(timer); };
  }, [session, when, from, to, kgNow]);

  if (!session) {
    return (
      <Screen>
        <Notice>{t.common.signInRequired}</Notice>
        <Button label={t.account.signIn} onPress={() => router.push("/sign-in")} />
      </Screen>
    );
  }
  if (placesFailed) {
    return (
      <Screen>
        <Notice tone="danger">{t.common.error}</Notice>
        <Button label={t.common.retry} onPress={reload} />
      </Screen>
    );
  }
  if (!places) return <Loading />;

  const s = t.cargo;
  const submit = async () => {
    const e: Record<string, string> = {};
    const kg = parseKg(weight);
    if (description.trim().length < 3) e.description = t.drive.required;
    if (kg == null) e.weight = s.weightInvalid;
    const dims = { length: parseCm(size.length, 2000), width: parseCm(size.width, 300), height: parseCm(size.height, 500) };
    if (Object.values(dims).some((d) => d === undefined)) e.size = t.drive.required;
    if (!from) e.from = t.drive.required;
    if (!to) e.to = t.drive.required;
    setErrors(e);
    if (Object.keys(e).length || !from || !to || kg == null) return;

    const chosen = resolveWhen(when, days, day, slot);
    setBusy(true);
    setFailure(null);
    const { data, error } = await supabase!.rpc("request_cargo", {
      p_type: cargoType, p_description: description.trim(), p_weight_kg: kg,
      p_length_cm: dims.length, p_width_cm: dims.width, p_height_cm: dims.height, p_needs_loading: loading === "yes",
      p_pickup_name: from.name, p_pickup_lat: from.lat, p_pickup_lng: from.lng, p_pickup_note: note.trim() || null,
      p_dropoff_name: to.name, p_dropoff_lat: to.lat, p_dropoff_lng: to.lng,
      p_ready_at: cargoReadyAt(chosen.day, chosen.slot).toISOString(), p_idempotency_key: key,
      p_riders: travelling === "yes" ? riders : 0,
    });
    setBusy(false);
    if (error) return setFailure(error.message || t.common.error);
    router.replace({ pathname: "/cargo/[id]", params: { id: data as string } });
  };

  const fee = wallet?.fees_enabled ? wallet.fees.cargo ?? 0 : 0;

  return (
    <Screen>
      <Text style={[type.small, { color: c.textSoft, marginBottom: space.md }]}>{s.sendHint}</Text>

      <ChipGroup<CargoType> label={s.what} value={cargoType} onChange={setCargoType}
        options={CARGO_TYPES.map((k) => ({ value: k, label: s.types[k] }))} />
      <Field label={s.description} placeholder={s.descriptionPlaceholder} value={description} onChangeText={setDescription}
        maxLength={300} error={errors.description} />
      <Field label={s.weight} keyboardType="number-pad" value={weight} onChangeText={setWeight} placeholder="1000" error={errors.weight} />

      <Text style={[type.small, { color: c.textSoft, fontWeight: "600", marginBottom: space.xs }]}>{s.size}</Text>
      <View style={{ flexDirection: "row", gap: space.sm }}>
        {(["length", "width", "height"] as const).map((k) => (
          <View key={k} style={{ flex: 1 }}>
            <Field label={s[k]} keyboardType="number-pad" value={size[k]} maxLength={4}
              onChangeText={(v) => setSize((d) => ({ ...d, [k]: v }))} />
          </View>
        ))}
      </View>
      {errors.size ? <View style={{ marginTop: -space.md, marginBottom: space.md }}><Notice tone="danger">{s.size}</Notice></View> : null}

      <Text style={[type.small, { color: c.textSoft, fontWeight: "600", marginBottom: space.xs }]}>{s.loading}</Text>
      <View style={{ marginBottom: space.lg }}>
        <Segmented<"yes" | "no"> label={s.loading} value={loading} onChange={setLoading}
          options={[{ value: "no", label: s.loadingNo }, { value: "yes", label: s.loadingYes }]} />
      </View>

      <Text style={[type.small, { color: c.textSoft, fontWeight: "600", marginBottom: space.xs }]}>{s.travelling}</Text>
      <View style={{ marginBottom: space.lg }}>
        <Segmented<"yes" | "no"> label={s.travelling} value={travelling} onChange={setTravelling}
          options={[{ value: "no", label: s.travellingNo }, { value: "yes", label: s.travellingYes }]} />
      </View>
      {travelling === "yes" ? (
        <NumberStepper label={s.riders} value={riders} onChange={setRiders} min={1} max={6} hint={s.ridersHint}
          decreaseLabel={s.fewerPeople} increaseLabel={s.morePeople} />
      ) : null}

      <SectionTitle>{s.from}</SectionTitle>
      <PlacePicker label={s.from} value={from} onChange={setFrom} places={places} exclude={to ? [to.id] : []} exact />
      {errors.from && !from ? <Text style={[type.small, { color: c.danger, marginTop: -space.md, marginBottom: space.md }]}>{errors.from}</Text> : null}
      <Field label={s.note} placeholder={s.notePlaceholder} value={note} onChangeText={setNote} maxLength={200} />
      <PlacePicker label={s.to} value={to} onChange={setTo} places={places} exclude={from ? [from.id] : []} exact />
      {errors.to && !to ? <Text style={[type.small, { color: c.danger, marginTop: -space.md, marginBottom: space.md }]}>{errors.to}</Text> : null}

      <WhenPicker label={s.ready} when={when} onWhen={setWhen} days={days} day={day} onDay={setDay} slot={slot} onSlot={setSlot} nowHint={s.nowHint} />
      {when === "now" && spaceNow != null ? (
        <View style={{ marginTop: -space.sm, marginBottom: space.lg }}>
          <Notice>{spaceNow > 0 ? s.spaceNow(spaceNow) : s.noSpaceNow}</Notice>
        </View>
      ) : null}

      <Text style={[type.small, { color: c.textMuted, marginBottom: space.md }]}>
        {fee > 0 ? `${s.howItWorks} ${t.wallet.feeOnAccept(formatMoney(fee, wallet?.currency ?? "KES"))}` : s.howItWorks}
      </Text>
      {failure ? <Notice tone="danger">{failure}</Notice> : null}
      {failure && isRestricted(failure) ? <Button variant="quiet" label={t.standing.seeStanding} onPress={() => router.push("/standing")} /> : null}
      <Button label={s.ask} loading={busy} onPress={() => void submit()} />
    </Screen>
  );
}
