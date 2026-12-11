import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { Button, Card, ChipGroup, EmptyState, Field, Loading, Notice, Screen, SectionTitle } from "../../components/ui";
import { NumberStepper } from "../../components/NumberStepper";
import { useAuth } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import { supabase } from "../../lib/supabase";
import { displayPlate, isKenyanPlate, normalisePlate } from "../../lib/rides";
import { CAPACITY_VEHICLES, GOODS_VEHICLES, parseKg } from "../../lib/cargo";
import { services } from "../../features";
import { PSV_MAX_SEATS, PSV_VEHICLES } from "../../lib/transit";
import { space, type, useColors } from "../../theme/tokens";

const CATEGORIES = ["saloon", "hatchback", "station_wagon", "suv", "van", "pickup", "motorbike", "tuktuk",
  ...(services.cargo ? GOODS_VEHICLES : []), ...(services.publicTransport ? PSV_VEHICLES : [])] as const;
// Passenger seats each type may carry (a boda boda one, a tuk-tuk up to three).
const MAX_SEATS: Record<string, number> = { motorbike: 1, tuktuk: 3 };
type Category = (typeof CATEGORIES)[number] | (typeof GOODS_VEHICLES)[number] | (typeof PSV_VEHICLES)[number];
// Matatus and buses have more seats than a chip row can show, so their seats are typed.
const isPsv = (k: string) => (PSV_VEHICLES as readonly string[]).includes(k);
// Trucks carry goods only, so they take no passenger seats and need a carrying capacity.
const isGoods = (k: string) => (GOODS_VEHICLES as readonly string[]).includes(k);
const carries = (k: string) => (CAPACITY_VEHICLES as readonly string[]).includes(k);
type Vehicle = { id: string; category: Category; make: string; model: string; colour: string; plate: string; seats: number; year: number | null; active: boolean; capacity_kg: number | null };

export default function Vehicles() {
  const c = useColors();
  const { t } = useI18n();
  const { session } = useAuth();
  // Coming from "Start earning": the kind of vehicle is already chosen, and saving goes on to Go online.
  const params = useLocalSearchParams<{ category?: string; next?: string }>();
  const startCategory = (CATEGORIES as readonly string[]).includes(params.category ?? "") ? (params.category as Category) : undefined;
  const [vehicles, setVehicles] = useState<Vehicle[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    if (!supabase || !session) return;
    setFailed(false);
    const { data, error } = await supabase
      .from("vehicles")
      .select("id, category, make, model, colour, plate, seats, year, active, capacity_kg")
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
            {[displayPlate(v.plate), t.drive.categories[v.category], isGoods(v.category) ? null : t.drive.seatsCount(v.seats),
              v.capacity_kg ? t.drive.capacityShort(t.cargo.tonnes(v.capacity_kg)) : null, v.year ? String(v.year) : null].filter(Boolean).join(" · ")}
          </Text>
          {services.cargo && carries(v.category) ? <CapacityEditor vehicle={v} onSaved={load} /> : null}
          <View style={{ marginTop: space.md }}>
            <Button variant="quiet" label={v.active ? t.drive.stopUsing : t.drive.useAgain} onPress={() => void setActive(v, !v.active)} />
          </View>
        </Card>
      ))}
      {adding ? (
        <AddVehicle
          ownerId={session.user.id}
          initialCategory={startCategory}
          onSaved={async (category) => {
            setAdding(false);
            await load();
            if (params.next === "start" && !isGoods(category) && !isPsv(category)) router.replace("/drive/online");
            else if (isGoods(category)) router.replace("/drive/cargo");
            else if (isPsv(category)) router.replace("/drive/transit");
            else if (vehicles.length === 0) router.replace("/drive/publish");
          }}
        />
      ) : (
        <Button variant="secondary" label={t.drive.addVehicle} onPress={() => setAdding(true)} />
      )}
    </Screen>
  );
}

function AddVehicle({ ownerId, onSaved, initialCategory }: {
  ownerId: string; onSaved: (category: Category) => void; initialCategory?: Category;
}) {
  const { t } = useI18n();
  const [category, setCategory] = useState<Category>(initialCategory ?? "saloon");
  const [make, setMake] = useState("");
  const [model, setModel] = useState("");
  const [colour, setColour] = useState("");
  const [plate, setPlate] = useState("");
  const [seats, setSeats] = useState(3);
  const [year, setYear] = useState("");
  const [capacity, setCapacity] = useState("");
  const [psvSeats, setPsvSeats] = useState("14");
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
    const psvSeatCount = isPsv(category) && /^\d{1,2}$/.test(psvSeats.trim()) ? Number(psvSeats.trim()) : null;
    if (isPsv(category) && (psvSeatCount === null || psvSeatCount < 1 || psvSeatCount > PSV_MAX_SEATS[category])) {
      e.psvSeats = t.transit.psvSeatsInvalid(PSV_MAX_SEATS[category]);
    }
    // Capacity is required for trucks and optional for vans and pick-ups (needed only to carry cargo).
    const kg = capacity.trim() ? parseKg(capacity) : null;
    const tooSmall = kg != null && kg < 10;
    if ((isGoods(category) && kg == null) || (capacity.trim() && kg == null) || tooSmall) e.capacity = t.drive.capacityRequired;
    setErrors(e);
    if (Object.keys(e).length) return;

    setBusy(true);
    setFailure(null);
    const { error } = await supabase!.from("vehicles").insert({
      owner_id: ownerId, category, make: make.trim(), model: model.trim(), colour: colour.trim(),
      plate: normalisePlate(plate), seats: isGoods(category) ? 1 : isPsv(category) ? psvSeatCount ?? 1 : seats, year: y, capacity_kg: carries(category) ? kg : null,
    });
    setBusy(false);
    if (error) return setFailure(error.code === "23505" ? t.drive.plateDuplicate : t.common.error);
    onSaved(category);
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
      {isPsv(category) ? (
        <NumberStepper label={t.drive.seats} hint={errors.psvSeats ?? t.transit.psvSeatsHelp(PSV_MAX_SEATS[category])}
          value={Math.min(Number(psvSeats) || 1, PSV_MAX_SEATS[category])} onChange={(n) => setPsvSeats(String(n))}
          min={1} max={PSV_MAX_SEATS[category]} decreaseLabel={t.travel.fewerSeats} increaseLabel={t.travel.moreSeats} />
      ) : isGoods(category) ? null : (
        <NumberStepper label={t.drive.seats} value={seats} onChange={setSeats} min={1} max={MAX_SEATS[category] ?? 7}
          decreaseLabel={t.travel.fewerSeats} increaseLabel={t.travel.moreSeats} />
      )}
      {services.cargo && carries(category) ? (
        <Field label={t.drive.capacity} help={t.drive.capacityHelp} value={capacity} onChangeText={setCapacity}
          keyboardType="number-pad" maxLength={5} error={errors.capacity} />
      ) : null}
      <Field label={t.drive.year} value={year} onChangeText={setYear} keyboardType="number-pad" maxLength={4} error={errors.year} />
      {failure ? <Notice tone="danger">{failure}</Notice> : null}
      <Button label={t.drive.saveVehicle} loading={busy} onPress={() => void save()} />
    </Card>
  );
}

// Add or change the carrying capacity of a van, pick-up or truck already on the account.
function CapacityEditor({ vehicle, onSaved }: { vehicle: Vehicle; onSaved: () => Promise<void> }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(vehicle.capacity_kg ? String(vehicle.capacity_kg) : "");
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  if (!open) {
    return vehicle.capacity_kg ? null : (
      <View style={{ marginTop: space.sm }}>
        <Button variant="secondary" label={t.drive.setCapacity} onPress={() => setOpen(true)} />
      </View>
    );
  }
  const save = async () => {
    const kg = parseKg(value);
    if (kg == null || kg < 10) return setError(t.drive.capacityRequired);
    setBusy(true);
    const { error: e } = await supabase!.from("vehicles").update({ capacity_kg: kg }).eq("id", vehicle.id);
    setBusy(false);
    if (e) return setError(t.common.error);
    setOpen(false);
    await onSaved();
  };
  return (
    <View style={{ marginTop: space.md }}>
      <Field label={t.drive.capacity} help={t.drive.capacityHelp} value={value} onChangeText={setValue}
        keyboardType="number-pad" maxLength={5} error={error} />
      <Button label={t.drive.setCapacity} loading={busy} onPress={() => void save()} />
    </View>
  );
}
