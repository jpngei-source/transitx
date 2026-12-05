import { useState } from "react";
import { Text, View } from "react-native";
import { router } from "expo-router";
import { Button, ChipGroup, Field, Loading, Notice, Screen, SectionTitle, Segmented } from "../../components/ui";
import { PlacePicker } from "../../components/PlacePicker";
import { useAuth } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import type { CargoType } from "../../i18n/en";
import { supabase } from "../../lib/supabase";
import { usePlaces } from "../../lib/places";
import type { Place } from "../../lib/rides";
import { formatMoney } from "../../lib/rides";
import { useWallet } from "../../lib/wallet";
import { isRestricted } from "../../lib/fees";
import { CARGO_TYPES, parseCm, parseKg, readyAt } from "../../lib/cargo";
import { space, type, useColors } from "../../theme/tokens";

const newKey = () => `cargo-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

// Send cargo: what it is, how heavy, where from and to, and when it's ready. Transporters then send prices.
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
  const [from, setFrom] = useState<Place | null>(null);
  const [to, setTo] = useState<Place | null>(null);
  const [note, setNote] = useState("");
  const [days, setDays] = useState(0);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [key] = useState(newKey);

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

    setBusy(true);
    setFailure(null);
    const { data, error } = await supabase!.rpc("request_cargo", {
      p_type: cargoType, p_description: description.trim(), p_weight_kg: kg,
      p_length_cm: dims.length, p_width_cm: dims.width, p_height_cm: dims.height, p_needs_loading: loading === "yes",
      p_pickup_name: from.name, p_pickup_lat: from.lat, p_pickup_lng: from.lng, p_pickup_note: note.trim() || null,
      p_dropoff_name: to.name, p_dropoff_lat: to.lat, p_dropoff_lng: to.lng,
      p_ready_at: readyAt(days).toISOString(), p_idempotency_key: key,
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

      <SectionTitle>{s.from}</SectionTitle>
      <PlacePicker label={s.from} value={from} onChange={setFrom} places={places} exclude={to ? [to.id] : []} exact />
      {errors.from && !from ? <Text style={[type.small, { color: c.danger, marginTop: -space.md, marginBottom: space.md }]}>{errors.from}</Text> : null}
      <Field label={s.note} placeholder={s.notePlaceholder} value={note} onChangeText={setNote} maxLength={200} />
      <PlacePicker label={s.to} value={to} onChange={setTo} places={places} exclude={from ? [from.id] : []} exact />
      {errors.to && !to ? <Text style={[type.small, { color: c.danger, marginTop: -space.md, marginBottom: space.md }]}>{errors.to}</Text> : null}

      <ChipGroup<number> label={s.ready} value={days} onChange={setDays}
        options={[{ value: 0, label: s.readyNow }, { value: 1, label: s.readyTomorrow }, { value: 2, label: s.readyIn2 }, { value: 3, label: s.readyIn3 }]} />

      <Text style={[type.small, { color: c.textMuted, marginBottom: space.md }]}>
        {fee > 0 ? `${s.howItWorks} ${t.wallet.feeOnAccept(formatMoney(fee, wallet?.currency ?? "KES"))}` : s.howItWorks}
      </Text>
      {failure ? <Notice tone="danger">{failure}</Notice> : null}
      {failure && isRestricted(failure) ? <Button variant="quiet" label={t.standing.seeStanding} onPress={() => router.push("/standing")} /> : null}
      <Button label={s.ask} loading={busy} onPress={() => void submit()} />
    </Screen>
  );
}
