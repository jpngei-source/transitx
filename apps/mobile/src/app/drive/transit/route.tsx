import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { router, Stack, useFocusEffect, useLocalSearchParams } from "expo-router";
import { Button, Card, ChipGroup, Field, Loading, Notice, Screen, SectionTitle } from "../../../components/ui";
import { PlacePicker } from "../../../components/PlacePicker";
import { useAuth } from "../../../auth/AuthProvider";
import { useI18n } from "../../../i18n";
import { supabase } from "../../../lib/supabase";
import { usePlaces } from "../../../lib/places";
import { formatMoney, type Place } from "../../../lib/rides";
import { isRestricted } from "../../../lib/fees";
import { ROUTE_KINDS, stageFare, stagesProblem, wholeNumber, type MyRoute, type RouteKind } from "../../../lib/transit";
import { space, type, useColors } from "../../../theme/tokens";

type Stage = { place: Place | null; minutes: string; fare: string };
const MAX_STAGES = 40;
const toShillings = (minor: number) => String(Math.round(minor / 100));

// A new route (stages in order with minutes and fares from the first stage), or, with ?id=, new fares
// for an existing route. Seats already booked keep the fare they were booked at.
export default function TransitRoute() {
  const c = useColors();
  const { t } = useI18n();
  const { session } = useAuth();
  const { id } = useLocalSearchParams<{ id?: string }>();
  const { places, failed: placesFailed, reload } = usePlaces();
  const [existing, setExisting] = useState<MyRoute | null>(null);
  const [kind, setKind] = useState<RouteKind>("matatu");
  const [number, setNumber] = useState("");
  const [name, setName] = useState("");
  const [minFare, setMinFare] = useState("50");
  const [stages, setStages] = useState<Stage[]>([{ place: null, minutes: "0", fare: "0" }, { place: null, minutes: "", fare: "" }]);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [loaded, setLoaded] = useState(!id);

  const load = useCallback(async () => {
    if (!supabase || !session || !id) return;
    const { data, error } = await supabase.rpc("my_transit_routes");
    const r = (data as MyRoute[] | null)?.find((x) => x.route_id === id);
    if (error || !r) return setFailure(t.common.error);
    setExisting(r);
    setMinFare(toShillings(Number(r.min_fare_minor)));
    setStages(r.stops.map((st) => ({ place: { id: `stop-${st.seq}`, name: st.name, region: "", kind: "area", lat: st.lat, lng: st.lng },
      minutes: String(st.minutes), fare: toShillings(Number(st.fare_minor)) })));
    setLoaded(true);
  }, [session, id, t]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  if (!session) return <Screen><Notice>{t.common.signInRequired}</Notice></Screen>;
  if (placesFailed) {
    return (
      <Screen>
        <Notice tone="danger">{t.common.error}</Notice>
        <Button label={t.common.retry} onPress={reload} />
      </Screen>
    );
  }
  if (!places || !loaded) return failure ? <Screen><Notice tone="danger">{failure}</Notice></Screen> : <Loading />;

  const s = t.transit;
  const parsed = stages.map((st) => ({ named: st.place !== null, minutes: wholeNumber(st.minutes, 2880), fare: wholeNumber(st.fare, 20000) }));
  const min = wholeNumber(minFare, 10000);
  const editingFares = existing !== null;
  const autoName = stages[0]?.place && stages[stages.length - 1]?.place
    ? `${stages[0].place.name} – ${stages[stages.length - 1].place!.name}` : "";
  const update = (i: number, patch: Partial<Stage>) => setStages((all) => all.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  // A worked example so the operator can see what passengers will pay.
  const example = !stagesProblem(parsed, min) && stages.length >= 3
    ? stageFare(parsed.map((p) => ({ fare_minor: p.fare! * 100 })), 1, 2, min! * 100) : null;

  const save = async () => {
    const routeName = (name.trim() || autoName).slice(0, 80);
    const bad = stagesProblem(parsed, min) || (!editingFares && routeName.length < 3);
    setInvalid(bad);
    if (bad) return;
    setBusy(true);
    setFailure(null);
    const { error } = editingFares
      ? await supabase!.rpc("set_transit_fares", { p_route: existing!.route_id, p_min_fare_minor: min! * 100,
          p_fares: parsed.map((p) => p.fare! * 100) })
      : await supabase!.rpc("create_transit_route", {
          p_kind: kind, p_number: number.trim() || null, p_name: routeName, p_min_fare_minor: min! * 100,
          p_stops: stages.map((st, i) => ({ name: st.place!.name, lat: st.place!.lat, lng: st.place!.lng,
            minutes: parsed[i].minutes, fare_minor: parsed[i].fare! * 100 })),
        });
    setBusy(false);
    if (error) return setFailure(error.message || t.common.error);
    router.back();
  };

  return (
    <Screen>
      <Stack.Screen options={{ title: editingFares ? s.changeFares : s.newRoute }} />
      {editingFares ? (
        <Text accessibilityRole="header" style={[type.heading, { color: c.text, marginBottom: space.md }]}>
          {s.routeLabel(existing.number, existing.name)}
        </Text>
      ) : (
        <>
          <ChipGroup<RouteKind> label={s.kind} value={kind} onChange={setKind} options={ROUTE_KINDS.map((k) => ({ value: k, label: s.kinds[k] }))} />
          <Field label={s.number} value={number} onChangeText={setNumber} maxLength={10} autoCapitalize="characters" />
          <Field label={s.name} placeholder={autoName || s.namePlaceholder} value={name} onChangeText={setName} maxLength={80} />
        </>
      )}
      <Field label={s.minFare} help={s.minFareHelp} value={minFare} onChangeText={setMinFare} keyboardType="number-pad" maxLength={5} />

      <SectionTitle>{s.stagesTitle}</SectionTitle>
      <Text style={[type.small, { color: c.textMuted, marginBottom: space.md }]}>{s.stagesHelp}</Text>
      {stages.map((st, i) => (
        <Card key={i} style={{ marginBottom: space.md }}>
          {editingFares ? (
            <Text style={[type.subheading, { color: c.text, marginBottom: space.sm }]}>{`${i + 1}. ${st.place?.name}`}</Text>
          ) : (
            <PlacePicker label={s.stage(i + 1)} value={st.place} places={places}
              onChange={(p) => update(i, { place: p })}
              onRemove={i >= 2 ? () => setStages((all) => all.filter((_, j) => j !== i)) : undefined} />
          )}
          {i === 0 ? null : (
            <View style={{ flexDirection: "row", gap: space.sm }}>
              <View style={{ flex: 1 }}>
                {editingFares ? (
                  <Text style={[type.small, { color: c.textSoft }]}>{`${s.minutes}: ${st.minutes}`}</Text>
                ) : (
                  <Field label={s.minutes} value={st.minutes} onChangeText={(v) => update(i, { minutes: v })} keyboardType="number-pad" maxLength={4} />
                )}
              </View>
              <View style={{ flex: 1 }}>
                <Field label={s.fareFromStart} value={st.fare} onChangeText={(v) => update(i, { fare: v })} keyboardType="number-pad" maxLength={5} />
              </View>
            </View>
          )}
        </Card>
      ))}
      {!editingFares && stages.length < MAX_STAGES ? (
        <View style={{ marginBottom: space.lg }}>
          <Button variant="quiet" label={`+ ${s.addStage}`} onPress={() => setStages((all) => [...all, { place: null, minutes: "", fare: "" }])} />
        </View>
      ) : null}

      {example !== null && stages[1].place && stages[2].place ? (
        <Text style={[type.small, { color: c.textMuted, marginBottom: space.md }]}>
          {`${stages[1].place.name} → ${stages[2].place.name}: ${formatMoney(example)}`}
        </Text>
      ) : null}
      {invalid ? <Notice tone="danger">{s.routeInvalid}</Notice> : null}
      {failure ? <Notice tone="danger">{failure}</Notice> : null}
      {failure && isRestricted(failure) ? <Button variant="quiet" label={t.standing.seeStanding} onPress={() => router.push("/standing")} /> : null}
      <Button label={editingFares ? s.saveFares : s.saveRoute} loading={busy} onPress={() => void save()} />
    </Screen>
  );
}
