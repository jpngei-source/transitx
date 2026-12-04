import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import { Button, Card, ChipGroup, EmptyState, Field, Loading, Notice, Screen, SectionTitle } from "../../components/ui";
import { useAuth } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import { supabase } from "../../lib/supabase";
import { displayPlate, isKenyanPlate, normalisePlate } from "../../lib/rides";
import { space, type, useColors } from "../../theme/tokens";

const CATEGORIES = ["saloon", "hatchback", "station_wagon", "suv", "van", "pickup", "motorbike", "tuktuk"] as const;
// Passenger seats each type may carry (a boda boda one, a tuk-tuk up to three).
const MAX_SEATS: Record<string, number> = { motorbike: 1, tuktuk: 3 };
type Category = (typeof CATEGORIES)[number];
type Vehicle = { id: string; category: Category; make: string; model: string; colour: string; plate: string; seats: number; year: number | null; active: boolean };

export default function Vehicles() {
  const c = useColors();
  const { t } = useI18n();
  const { session } = useAuth();
  const [vehicles, setVehicles] = useState<Vehicle[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    if (!supabase || !session) return;
    setFailed(false);
    const { data, error } = await supabase
      .from("vehicles")
      .select("id, category, make, model, colour, plate, seats, year, active")
      .eq("owner_id", session.user.id)
      .order("active", { ascending: false })
      .order("created_at");
    if (error) return setFailed(true);
    setVehicles(data as Vehicle[]);
    if (data.length === 0) setAdding(true);
  }, [session]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const setActive = async (v: Vehicle, active: boolean) => {
    const { error } = await supabase!.from("vehicles").update({ active }).eq("id", v.id);
    if (error) return setFailed(true);
    await load();
  };

  if (!session) return <Screen><Notice>{t.common.signInRequired}</Notice></Screen>;
  if (failed) {
    return (
      <Screen>
        <Notice tone="danger">{t.common.error}</Notice>
        <Button label={t.common.retry} onPress={() => void load()} />
      </Screen>
    );
  }
  if (!vehicles) return <Loading />;

  return (
    <Screen>
      {vehicles.length === 0 && !adding ? (
        <EmptyState icon="car-outline" title={t.drive.noVehicles} hint={t.drive.noVehiclesHint} />
      ) : null}
      {vehicles.map((v) => (
        <Card key={v.id} style={{ marginBottom: space.md, opacity: v.active ? 1 : 0.6 }}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", gap: space.sm }}>
            <Text style={[type.subheading, { color: c.text, flex: 1 }]}>{`${v.colour} ${v.make} ${v.model}`}</Text>
            <Text style={[type.caption, { color: v.active ? c.success : c.textMuted }]}>{v.active ? t.drive.inUse : t.drive.notInUse}</Text>
          </View>
          <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>
            {`${displayPlate(v.plate)} · ${t.drive.categories[v.category]} · ${t.drive.seatsCount(v.seats)}${v.year ? ` · ${v.year}` : ""}`}
          </Text>
          <View style={{ marginTop: space.md }}>
            <Button variant="quiet" label={v.active ? t.drive.stopUsing : t.drive.useAgain} onPress={() => void setActive(v, !v.active)} />
          </View>
        </Card>
      ))}
      {adding ? (
        <AddVehicle
          ownerId={session.user.id}
          onSaved={async () => {
            setAdding(false);
            await load();
            if (vehicles.length === 0) router.replace("/drive/publish");
          }}
        />
      ) : (
        <Button variant="secondary" label={t.drive.addVehicle} onPress={() => setAdding(true)} />
      )}
    </Screen>
  );
}

function AddVehicle({ ownerId, onSaved }: { ownerId: string; onSaved: () => void }) {
  const { t } = useI18n();
  const [category, setCategory] = useState<Category>("saloon");
  const [make, setMake] = useState("");
  const [model, setModel] = useState("");
  const [colour, setColour] = useState("");
  const [plate, setPlate] = useState("");
  const [seats, setSeats] = useState(3);
  const [year, setYear] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const save = async () => {
    const e: Record<string, string> = {};
    if (!make.trim()) e.make = t.drive.required;
    if (!model.trim()) e.model = t.drive.required;
    if (!colour.trim()) e.colour = t.drive.required;
    if (!isKenyanPlate(plate)) e.plate = t.drive.plateInvalid;
    const y = year.trim() ? Number(year.trim()) : null;
    if (y !== null && (!Number.isInteger(y) || y < 1980 || y > new Date().getFullYear() + 1)) e.year = t.drive.yearInvalid;
    setErrors(e);
    if (Object.keys(e).length) return;

    setBusy(true);
    setFailure(null);
    const { error } = await supabase!.from("vehicles").insert({
      owner_id: ownerId, category, make: make.trim(), model: model.trim(), colour: colour.trim(),
      plate: normalisePlate(plate), seats, year: y,
    });
    setBusy(false);
    if (error) return setFailure(error.code === "23505" ? t.drive.plateDuplicate : t.common.error);
    onSaved();
  };

  return (
    <Card>
      <SectionTitle>{t.drive.addVehicle}</SectionTitle>
      <ChipGroup<Category>
        label={t.drive.category}
        value={category}
        onChange={(k) => { setCategory(k); setSeats((n) => Math.min(n, MAX_SEATS[k] ?? 7)); }}
        options={CATEGORIES.map((k) => ({ value: k, label: t.drive.categories[k] }))}
      />
      <Field label={t.drive.make} placeholder={t.drive.makePlaceholder} value={make} onChangeText={setMake} error={errors.make} autoCapitalize="words" />
      <Field label={t.drive.model} placeholder={t.drive.modelPlaceholder} value={model} onChangeText={setModel} error={errors.model} autoCapitalize="words" />
      <Field label={t.drive.colour} placeholder={t.drive.colourPlaceholder} value={colour} onChangeText={setColour} error={errors.colour} autoCapitalize="words" />
      <Field
        label={t.drive.plate} placeholder={t.drive.platePlaceholder} help={t.drive.plateHelp} error={errors.plate}
        value={plate} onChangeText={setPlate} autoCapitalize="characters" autoCorrect={false} maxLength={10}
      />
      <ChipGroup<number>
        label={t.drive.seats}
        value={seats}
        onChange={setSeats}
        options={Array.from({ length: MAX_SEATS[category] ?? 7 }, (_, i) => ({ value: i + 1, label: String(i + 1) }))}
      />
      <Field label={t.drive.year} value={year} onChangeText={setYear} keyboardType="number-pad" maxLength={4} error={errors.year} />
      {failure ? <Notice tone="danger">{failure}</Notice> : null}
      <Button label={t.drive.saveVehicle} loading={busy} onPress={() => void save()} />
    </Card>
  );
}
