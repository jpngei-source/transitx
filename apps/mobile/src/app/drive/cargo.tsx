import { useCallback, useEffect, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, Card, ChipGroup, EmptyState, Field, Loading, Notice, Screen, SectionTitle, Segmented } from "../../components/ui";
import { PlacePicker } from "../../components/PlacePicker";
import { useAuth } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import { supabase } from "../../lib/supabase";
import { usePlaces } from "../../lib/places";
import { displayPlate, formatDistance, formatKenyaDateTime, formatMoney, type Place } from "../../lib/rides";
import { priceToMinor } from "../../lib/quotes";
import { feeProblem, isRestricted, type FeeProblem } from "../../lib/fees";
import { hoursLeft, isNeededNow, nairobiDay, parseKg, type MyCargoJob, type OpenCargoRequest } from "../../lib/cargo";
import { radius, space, type, useColors } from "../../theme/tokens";

type Profile = { base_name: string; base_lat: number; base_lng: number; reach_km: number; per_km_minor: number; per_tonne_minor: number;
  minimum_minor: number; loading_minor: number; waiting_per_hour_minor: number; special_note: string | null; active: boolean };
type Vehicle = { id: string; category: string; make: string; model: string; plate: string; capacity_kg: number | null };
type Trip = { id: string; from_name: string; to_name: string; leaves_on: string; space_kg: number; leaves_at: string | null; available_until: string | null };
type Draft = { reach: string; perKm: string; perTonne: string; minimum: string; loading: string; waiting: string; note: string; active: boolean };

const shillings = (text: string) => {
  const clean = text.replace(/[,\s]/g, "");
  return /^\d{1,7}$/.test(clean) ? Number(clean) * 100 : null;
};
const toText = (minor: number) => String(Math.round(minor / 100));

// The transporter's cargo screen: base and rates, loads near them (quote, counter, accept), their jobs,
// and trips they're already making with space (return loads).
export default function DriveCargo() {
  const c = useColors();
  const { t, language } = useI18n();
  const { session } = useAuth();
  const { places } = usePlaces();
  const [ready, setReady] = useState<{ checks: boolean; vehicles: Vehicle[] } | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [editing, setEditing] = useState(false);
  const [base, setBase] = useState<Place | null>(null);
  const [draft, setDraft] = useState<Draft>({ reach: "100", perKm: "", perTonne: "0", minimum: "", loading: "0", waiting: "0", note: "", active: true });
  const [loads, setLoads] = useState<OpenCargoRequest[]>([]);
  const [jobs, setJobs] = useState<MyCargoJob[]>([]);
  const [trips, setTrips] = useState<Trip[]>([]);
  const [failed, setFailed] = useState(false);
  const [message, setMessage] = useState<{ tone: "info" | "danger"; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!supabase || !session) return;
    const uid = session.user.id;
    const [checks, v, p, o, j, tr] = await Promise.all([
      supabase.rpc("can_carry_cargo", { p_user: uid }),
      supabase.from("vehicles").select("id, category, make, model, plate, capacity_kg").eq("owner_id", uid).eq("active", true),
      supabase.from("cargo_profiles").select("base_name, base, reach_km, per_km_minor, per_tonne_minor, minimum_minor, loading_minor, waiting_per_hour_minor, special_note, active")
        .eq("provider_id", uid).maybeSingle(),
      supabase.rpc("open_cargo_requests"),
      supabase.rpc("my_cargo_jobs"),
      supabase.from("cargo_return_trips").select("id, from_name, to_name, leaves_on, space_kg, leaves_at, available_until").eq("provider_id", uid).eq("active", true)
        .gte("leaves_on", nairobiDay(0)).order("leaves_on").order("leaves_at", { ascending: true, nullsFirst: true }),
    ]);
    if (checks.error || v.error || p.error || o.error || j.error || tr.error) return setFailed(true);
    setFailed(false);
    setReady({ checks: checks.data === true, vehicles: (v.data as Vehicle[]).filter((x) => x.capacity_kg) });
    const raw = p.data as (Omit<Profile, "base_lat" | "base_lng"> & { base: string | { coordinates: [number, number] } }) | null;
    if (raw) {
      const coords = typeof raw.base === "object" && raw.base ? raw.base.coordinates : null;
      const pr: Profile = { ...raw, base_lat: coords?.[1] ?? 0, base_lng: coords?.[0] ?? 0,
        per_km_minor: Number(raw.per_km_minor), per_tonne_minor: Number(raw.per_tonne_minor), minimum_minor: Number(raw.minimum_minor),
        loading_minor: Number(raw.loading_minor), waiting_per_hour_minor: Number(raw.waiting_per_hour_minor) };
      setProfile(pr);
    } else {
      setProfile(null);
      setEditing(true);
    }
    setLoads((o.data as OpenCargoRequest[]).map((r) => ({ ...r, amount_minor: r.amount_minor == null ? null : Number(r.amount_minor), fee_minor: Number(r.fee_minor) })));
    setJobs((j.data as MyCargoJob[]).filter((x) => x.my_role === "provider").map((x) => ({ ...x, agreed_minor: Number(x.agreed_minor) })));
    setTrips(tr.data as Trip[]);
  }, [session]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));
  useEffect(() => {
    const poll = setInterval(() => void load(), 30000);
    return () => clearInterval(poll);
  }, [load]);

  const startEditing = () => {
    if (profile) {
      setDraft({ reach: String(profile.reach_km), perKm: toText(profile.per_km_minor), perTonne: toText(profile.per_tonne_minor),
        minimum: toText(profile.minimum_minor), loading: toText(profile.loading_minor), waiting: toText(profile.waiting_per_hour_minor),
        note: profile.special_note ?? "", active: profile.active });
      setBase(places?.find((x) => x.name === profile.base_name) ?? { id: "saved", name: profile.base_name, region: "", kind: "town", lat: profile.base_lat, lng: profile.base_lng } as Place);
    }
    setEditing(true);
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
  if (!ready || !places) return <Loading />;
  const s = t.cargo;

  if (!ready.checks) {
    return (
      <Screen>
        <EmptyState icon="shield-checkmark-outline" title={s.driveTitle} hint={s.needChecks} />
        <Button label={t.drive.continueVerification}
          onPress={() => router.push({ pathname: "/verification/[capability]", params: { capability: "carry_cargo_for_hire" } })} />
      </Screen>
    );
  }
  if (ready.vehicles.length === 0) {
    return (
      <Screen>
        <EmptyState icon="cube-outline" title={s.driveTitle} hint={s.needVehicle} />
        <Button label={t.drive.addVehicle} onPress={() => router.push("/drive/vehicles")} />
      </Screen>
    );
  }

  const saveProfile = async () => {
    const reach = Number(draft.reach);
    const [perKm, perTonne, minimum, loadingCharge, waiting] = [draft.perKm, draft.perTonne, draft.minimum, draft.loading, draft.waiting].map(shillings);
    if (!base || perKm == null || perTonne == null || minimum == null || loadingCharge == null || waiting == null
        || !Number.isInteger(reach) || reach < 5 || reach > 1000) {
      return setMessage({ tone: "danger", text: s.profileInvalid });
    }
    setBusy("profile");
    const { error } = await supabase!.rpc("set_cargo_profile", {
      p_base_name: base.name, p_base_lat: base.lat, p_base_lng: base.lng, p_reach_km: reach, p_per_km_minor: perKm,
      p_per_tonne_minor: perTonne, p_minimum_minor: minimum, p_loading_minor: loadingCharge, p_waiting_per_hour_minor: waiting,
      p_special_note: draft.note.trim() || null, p_active: draft.active,
    });
    setBusy(null);
    if (error) return setMessage({ tone: "danger", text: error.message || t.common.error });
    setMessage({ tone: "info", text: s.profileSaved });
    setEditing(false);
    await load();
  };

  const money = (m: number) => formatMoney(m, "KES");

  return (
    <Screen>
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}

      {/* Base and rates */}
      <SectionTitle>{s.profileTitle}</SectionTitle>
      {editing ? (
        <Card>
          <Text style={[type.small, { color: c.textSoft, marginBottom: space.md }]}>{s.profileIntro}</Text>
          <PlacePicker label={s.base} value={base} onChange={setBase} places={places} />
          <Field label={s.reach} keyboardType="number-pad" value={draft.reach} onChangeText={(v) => setDraft((d) => ({ ...d, reach: v }))} maxLength={4} />
          <View style={{ flexDirection: "row", gap: space.sm }}>
            <View style={{ flex: 1 }}><Field label={s.perKm} keyboardType="number-pad" value={draft.perKm} onChangeText={(v) => setDraft((d) => ({ ...d, perKm: v }))} /></View>
            <View style={{ flex: 1 }}><Field label={s.perTonne} keyboardType="number-pad" value={draft.perTonne} onChangeText={(v) => setDraft((d) => ({ ...d, perTonne: v }))} /></View>
          </View>
          <View style={{ flexDirection: "row", gap: space.sm }}>
            <View style={{ flex: 1 }}><Field label={s.minimum} keyboardType="number-pad" value={draft.minimum} onChangeText={(v) => setDraft((d) => ({ ...d, minimum: v }))} /></View>
            <View style={{ flex: 1 }}><Field label={s.loadingCharge} keyboardType="number-pad" value={draft.loading} onChangeText={(v) => setDraft((d) => ({ ...d, loading: v }))} /></View>
          </View>
          <Field label={s.waitingHour} keyboardType="number-pad" value={draft.waiting} onChangeText={(v) => setDraft((d) => ({ ...d, waiting: v }))} />
          <Field label={s.special} help={s.specialHelp} value={draft.note} onChangeText={(v) => setDraft((d) => ({ ...d, note: v }))} maxLength={200} />
          <View style={{ marginBottom: space.lg }}>
            <Segmented<"on" | "off"> label={s.active} value={draft.active ? "on" : "off"} onChange={(v) => setDraft((d) => ({ ...d, active: v === "on" }))}
              options={[{ value: "on", label: s.active }, { value: "off", label: t.drive.notInUse }]} />
          </View>
          <Button label={s.saveProfile} loading={busy === "profile"} onPress={() => void saveProfile()} />
          {profile ? <Button variant="quiet" label={t.quotes.back} onPress={() => setEditing(false)} /> : null}
        </Card>
      ) : profile ? (
        <Pressable accessibilityRole="button" onPress={startEditing}>
          <Card>
            <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
              <Ionicons name="business-outline" size={20} color={c.brand} />
              <Text style={[type.subheading, { color: c.text, flex: 1 }]}>{`${profile.base_name} · ${profile.reach_km} km`}</Text>
              <Ionicons name="create-outline" size={18} color={c.textMuted} />
            </View>
            <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>
              {[s.rates(money(profile.per_km_minor), profile.per_tonne_minor ? money(profile.per_tonne_minor) : null),
                `${t.quotes.minimum.replace(/ \(KSh\)/, "")} ${money(profile.minimum_minor)}`].join(" · ")}
            </Text>
            {!profile.active ? <Text style={[type.small, { color: c.warning, marginTop: space.xs }]}>{t.drive.notInUse}</Text> : null}
          </Card>
        </Pressable>
      ) : null}

      {/* On the road with space: first, because a truck already moving needs loads fast */}
      {profile ? <ReturnTrips trips={trips} vehicles={ready.vehicles} places={places} onChanged={load} /> : null}

      {/* Current jobs */}
      {jobs.length ? <SectionTitle>{s.jobsTitle}</SectionTitle> : null}
      {jobs.map((j) => (
        <Pressable key={j.job_id} accessibilityRole="button" onPress={() => router.push({ pathname: "/cargo/job/[id]", params: { id: j.job_id } })}>
          <Card style={{ marginBottom: space.sm }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
              <Text style={[type.subheading, { color: c.text, flex: 1 }]}>{`${j.pickup_name} → ${j.dropoff_name}`}</Text>
              <Text style={[type.subheading, { color: c.text }]}>{formatMoney(j.agreed_minor, j.currency)}</Text>
            </View>
            <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>
              {`${s.jobStatuses[j.status]} · ${j.other_name} · ${s.tonnes(j.weight_kg)} · ${s.readyAt(formatKenyaDateTime(j.ready_at, language))}`}
            </Text>
          </Card>
        </Pressable>
      ))}

      {/* Loads near you */}
      {profile ? (
        <>
          <SectionTitle>{s.loadsTitle}</SectionTitle>
          {loads.length === 0 ? <EmptyState icon="cube-outline" title={s.noLoads} hint={s.noLoadsHint} /> : null}
          {loads.map((r) => (
            <LoadCard key={r.request_id} r={r} vehicles={ready.vehicles} onChanged={load} />
          ))}
        </>
      ) : null}
    </Screen>
  );
}

function LoadCard({ r, vehicles, onChanged }: { r: OpenCargoRequest; vehicles: Vehicle[]; onChanged: () => Promise<void> }) {
  const c = useColors();
  const { t, language } = useI18n();
  const s = t.cargo;
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [feeIssue, setFeeIssue] = useState<Exclude<FeeProblem, null> | null>(null);
  const money = (m: number) => formatMoney(m, r.currency);
  const quoted = !!r.my_quote_id;
  const ownerTurn = r.last_offer_by === "provider";
  const minor = typed ? priceToMinor(typed) : r.suggested.total_minor;
  const vehicle = vehicles.find((v) => v.id === r.vehicle_id);
  const parts = s.parts(`${formatDistance(r.distance_m)} ${money(r.suggested.distance_minor)}`,
    r.suggested.weight_minor ? `${s.tonnes(r.weight_kg)} ${money(r.suggested.weight_minor)}` : null,
    r.suggested.loading_minor ? `${s.loading.toLowerCase()} ${money(r.suggested.loading_minor)}` : null);

  const run = async (fn: () => PromiseLike<{ data?: unknown; error: { message: string; hint?: string } | null }>) => {
    setBusy(true);
    setFailure(null);
    setFeeIssue(null);
    const { data, error } = await fn();
    setBusy(false);
    if (error) {
      const problem = feeProblem(error);
      if (problem) setFeeIssue(problem);
      else setFailure(error.message || t.common.error);
    }
    await onChanged();
    return error ? null : data ?? true;
  };
  const accept = async (payBoth = false) => {
    const id = await run(() => supabase!.rpc("accept_cargo_offer", { p_quote: r.my_quote_id, p_pay_both: payBoth }));
    if (typeof id === "string") router.push({ pathname: "/cargo/job/[id]", params: { id } });
  };

  return (
    <Card style={{ marginBottom: space.md }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
        <Ionicons name="cube-outline" size={22} color={c.brand} />
        <Text style={[type.subheading, { color: c.text, flex: 1 }]}>{`${r.pickup_name} → ${r.dropoff_name}`}</Text>
      </View>
      {r.on_the_way || isNeededNow(r.ready_at) ? (
        <Text style={[type.small, { color: c.brand, fontWeight: "600", marginTop: space.xs }]}>
          {[isNeededNow(r.ready_at) ? s.neededNow : null, r.on_the_way ? s.onTheWay : null].filter(Boolean).join(" · ")}
        </Text>
      ) : null}
      <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>
        {[s.types[r.cargo_type], s.tonnes(r.weight_kg),
          [r.length_cm, r.width_cm, r.height_cm].every((d) => d != null) ? `${r.length_cm}×${r.width_cm}×${r.height_cm} cm` : null,
          r.needs_loading ? s.loading : null, r.riders > 0 ? s.ridersAlong(r.riders) : null].filter(Boolean).join(" · ")}
      </Text>
      <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>{r.description}</Text>
      <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>
        {`≈ ${formatDistance(r.distance_m)} · ${t.ondemand.pickupAway(formatDistance(r.pickup_distance_m))} · ${r.owner_name}${r.owner_rating ? ` ${t.ondemand.passengerRating(r.owner_rating)}` : ""}`}
      </Text>
      <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>
        {`${s.readyAt(formatKenyaDateTime(r.ready_at, language))} · ${t.quotes.endsIn(hoursLeft(r.expires_at))}`}
      </Text>
      {r.pickup_note ? <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>{t.ondemand.note(r.pickup_note)}</Text> : null}
      {r.fee_minor > 0 ? (
        <Text style={[type.small, { color: r.owner_fee_ready ? c.textMuted : c.warning, marginTop: space.xs }]}>
          {`${t.wallet.feeOnAccept(money(r.fee_minor))}${r.owner_fee_ready ? "" : ` · ${t.wallet.passengerShort}`}`}
        </Text>
      ) : null}

      {quoted ? (
        <View style={{ marginTop: space.md, padding: space.sm, borderRadius: radius.md, backgroundColor: c.surface }}>
          <Text style={[type.small, { color: c.textSoft }]}>
            {ownerTurn ? s.youQuoted(money(r.amount_minor ?? 0)) : s.ownerOffers(r.owner_name, money(r.amount_minor ?? 0))}
          </Text>
        </View>
      ) : null}

      {feeIssue ? (
        <View style={{ marginTop: space.md }}>
          <Notice tone="warning">{feeIssue === "own_short" ? t.wallet.ownShort(money(r.fee_minor)) : s.ownerShort(money(r.fee_minor))}</Notice>
          {feeIssue === "own_short" ? (
            <Button label={t.wallet.openWallet} onPress={() => router.push("/wallet")} />
          ) : (
            <Button label={t.wallet.payBoth(money(2 * r.fee_minor))} loading={busy} onPress={() => void accept(true)} />
          )}
        </View>
      ) : null}
      {failure ? <View style={{ marginTop: space.md }}><Notice tone="danger">{failure}</Notice></View> : null}
      {failure && isRestricted(failure) ? <Button variant="quiet" label={t.standing.seeStanding} onPress={() => router.push("/standing")} /> : null}

      {!quoted || !ownerTurn ? (
        <View style={{ marginTop: space.md, gap: space.sm }}>
          {quoted ? <Button label={t.quotes.accept(money(r.amount_minor ?? 0))} loading={busy} disabled={busy} onPress={() => void accept()} /> : null}
          <Text style={[type.small, { color: c.textSoft, fontWeight: "600" }]}>{quoted ? s.yourCounter : s.yourQuote}</Text>
          <TextInput accessibilityLabel={quoted ? s.yourCounter : s.yourQuote} keyboardType="number-pad" value={typed} onChangeText={setTyped}
            placeholder={String(r.suggested.total_minor / 100)} placeholderTextColor={c.textMuted}
            style={[type.body, { color: c.text, borderWidth: 1, borderColor: minor == null ? c.danger : c.border, borderRadius: radius.md, padding: space.md, backgroundColor: c.surface }]} />
          {!quoted ? <Text style={[type.small, { color: c.textMuted }]}>{s.suggestedFrom(money(r.suggested.total_minor), parts)}</Text> : null}
          {!quoted && vehicle ? (
            <Text style={[type.small, { color: c.textMuted }]}>{s.vehicleFor(`${vehicle.make} ${vehicle.model} ${displayPlate(vehicle.plate)}`)}</Text>
          ) : null}
          <Button variant={quoted ? "secondary" : "primary"}
            label={quoted ? s.sendCounter(minor ? money(minor) : "") : s.sendQuote(minor ? money(minor) : "")}
            loading={busy && !feeIssue} disabled={busy || minor == null || (quoted && !typed)}
            onPress={() => void (quoted
              ? run(() => supabase!.rpc("cargo_counter_offer", { p_quote: r.my_quote_id, p_amount_minor: minor, p_note: null }))
              : run(() => supabase!.rpc("send_cargo_quote", { p_request: r.request_id, p_vehicle: r.vehicle_id, p_amount_minor: minor, p_note: null })))
              .then(() => setTyped(""))} />
        </View>
      ) : null}

      {quoted ? (
        <View style={{ flexDirection: "row", gap: space.sm, marginTop: space.sm }}>
          <View style={{ flex: 1 }}>
            <Button variant="quiet" label={t.quotes.chat}
              onPress={() => router.push({ pathname: "/quote-chat/[quote]", params: { quote: r.my_quote_id!, kind: "cargo", name: r.owner_name } })} />
          </View>
          <View style={{ flex: 1 }}>
            <Button variant="quiet" label={t.quotes.withdraw} disabled={busy}
              onPress={() => void run(() => supabase!.rpc("withdraw_cargo_quote", { p_quote: r.my_quote_id }))} />
          </View>
        </View>
      ) : null}
    </Card>
  );
}

// Leaving now or soon lists the truck as on the road; a later day lists a planned trip as before.
type Leaving = "now" | "in1h" | "in3h" | "d0" | "d1" | "d2" | "d3" | "d5" | "d7";
const LEAVING: Leaving[] = ["now", "in1h", "in3h", "d0", "d1", "d2", "d3", "d5", "d7"];
const LEAVING_SOON: Partial<Record<Leaving, number>> = { now: 0, in1h: 60, in3h: 180 };

function ReturnTrips({ trips, vehicles, places, onChanged }: { trips: Trip[]; vehicles: Vehicle[]; places: Place[]; onChanged: () => Promise<void> }) {
  const c = useColors();
  const { t, language } = useI18n();
  const s = t.cargo;
  const [adding, setAdding] = useState(false);
  const [from, setFrom] = useState<Place | null>(null);
  const [to, setTo] = useState<Place | null>(null);
  const [leaving, setLeaving] = useState<Leaving>("now");
  const [vehicle, setVehicle] = useState<string>(vehicles[0]?.id ?? "");
  const [space_, setSpace] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const dayLabel = (iso: string) => formatKenyaDateTime(`${iso}T09:00:00+03:00`, language).split(",")[0];
  const leavingLabel = (l: Leaving) => {
    if (l === "now" || l === "in1h" || l === "in3h") return s.tripWhen[l];
    const d = Number(l.slice(1));
    return d === 0 ? s.laterToday : d === 1 ? s.tomorrow : s.inDays(d);
  };

  const add = async () => {
    const v = vehicles.find((x) => x.id === vehicle);
    const kg = parseKg(space_, v?.capacity_kg ?? 0);
    if (!from || !to || !v || kg == null) return setFailure(s.tripInvalid);
    setBusy(true);
    setFailure(null);
    const route = { p_vehicle: v.id, p_from_name: from.name, p_from_lat: from.lat, p_from_lng: from.lng,
      p_to_name: to.name, p_to_lat: to.lat, p_to_lng: to.lng, p_space_kg: kg };
    const soon = LEAVING_SOON[leaving];
    const { error } = soon != null
      ? await supabase!.rpc("post_road_space", { ...route, p_leaves_in_min: soon })
      : await supabase!.rpc("post_return_trip", { ...route, p_leaves_on: nairobiDay(Number(leaving.slice(1))) });
    setBusy(false);
    if (error) return setFailure(error.message || t.common.error);
    setAdding(false);
    setFrom(null);
    setTo(null);
    setSpace("");
    await onChanged();
  };

  return (
    <>
      <SectionTitle>{s.tripsTitle}</SectionTitle>
      <Text style={[type.small, { color: c.textSoft, marginBottom: space.md }]}>{s.tripsIntro}</Text>
      {trips.map((tr) => (
        <Card key={tr.id} style={{ marginBottom: space.sm }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
            <Text style={[type.small, { color: c.text, flex: 1 }]}>
              {tr.available_until
                ? s.tripLineNow(tr.from_name, tr.to_name, formatKenyaDateTime(tr.available_until, language).split(", ")[1], s.tonnes(tr.space_kg))
                : s.tripLine(tr.from_name, tr.to_name, dayLabel(tr.leaves_on), s.tonnes(tr.space_kg))}
            </Text>
            <Button variant="quiet" label={s.removeTrip}
              onPress={() => void supabase!.rpc("remove_return_trip", { p_trip: tr.id }).then(() => onChanged())} />
          </View>
        </Card>
      ))}
      {adding ? (
        <Card>
          <ChipGroup<Leaving> label={s.tripDay} value={leaving} onChange={setLeaving}
            options={LEAVING.map((l) => ({ value: l, label: leavingLabel(l) }))} />
          {LEAVING_SOON[leaving] != null ? <Text style={[type.small, { color: c.textMuted, marginTop: -space.sm, marginBottom: space.lg }]}>{s.tripNowNote}</Text> : null}
          <PlacePicker label={LEAVING_SOON[leaving] != null ? s.tripFromNow : s.tripFrom} value={from} onChange={setFrom} places={places}
            exclude={to ? [to.id] : []} exact={LEAVING_SOON[leaving] != null} />
          <PlacePicker label={s.tripTo} value={to} onChange={setTo} places={places} exclude={from ? [from.id] : []} />
          {vehicles.length > 1 ? (
            <ChipGroup<string> label={s.tripVehicle} value={vehicle} onChange={setVehicle}
              options={vehicles.map((v) => ({ value: v.id, label: `${displayPlate(v.plate)} · ${s.tonnes(v.capacity_kg ?? 0)}` }))} />
          ) : null}
          <Field label={s.tripSpace} keyboardType="number-pad" value={space_} onChangeText={setSpace}
            placeholder={String(vehicles.find((v) => v.id === vehicle)?.capacity_kg ?? "")} />
          {failure ? <Notice tone="danger">{failure}</Notice> : null}
          <Button label={s.addTrip} loading={busy} onPress={() => void add()} />
          <Button variant="quiet" label={t.quotes.back} onPress={() => setAdding(false)} />
        </Card>
      ) : (
        <Button variant="secondary" label={s.addTrip} onPress={() => setAdding(true)} />
      )}
    </>
  );
}
