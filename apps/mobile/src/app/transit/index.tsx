import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, Card, ChipGroup, EmptyState, Loading, Notice, Screen, SectionTitle } from "../../components/ui";
import { PlacePicker } from "../../components/PlacePicker";
import { useAuth } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import { supabase } from "../../lib/supabase";
import { usePlaces } from "../../lib/places";
import { dayLabel, formatKenyaDateTime, formatMoney, placeFromParam, upcomingDays, type Place } from "../../lib/rides";
import { kenyaTime, walkText, type Departure, type MyTicket } from "../../lib/transit";
import { space, type, useColors } from "../../theme/tokens";

// Bus & matatu: the passenger's tickets, and a search for departures between two places on a day.
export default function Transit() {
  const c = useColors();
  const { t, language } = useI18n();
  const { session } = useAuth();
  const { places, failed: placesFailed, reload } = usePlaces();
  const days = useMemo(() => upcomingDays(new Date(), 7), []);
  const [from, setFrom] = useState<Place | null>(null);
  const [to, setTo] = useState<Place | null>(null);
  const [day, setDay] = useState(days[0]);
  const [results, setResults] = useState<Departure[] | null>(null);
  const [tickets, setTickets] = useState<MyTicket[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // Arriving from "Where to?" with both places chosen: fill them in and search straight away.
  const params = useLocalSearchParams<{ from?: string; to?: string }>();
  const prefilled = useRef(false);
  useEffect(() => {
    if (prefilled.current || !places || !params.from || !params.to) return;
    prefilled.current = true;
    setFrom(placeFromParam(params.from, places));
    setTo(placeFromParam(params.to, places));
  }, [places, params.from, params.to]);

  const loadTickets = useCallback(async () => {
    if (!supabase || !session) return;
    const { data, error } = await supabase.rpc("my_transit_tickets");
    if (!error) setTickets((data as MyTicket[]).map((k) => ({ ...k, total_minor: Number(k.total_minor) })));
  }, [session]);
  useFocusEffect(useCallback(() => { void loadTickets(); }, [loadTickets]));

  const search = useCallback(async () => {
    if (!supabase || !from || !to) return;
    setBusy(true);
    setFailure(null);
    const { data, error } = await supabase.rpc("search_transit", {
      p_from_lat: from.lat, p_from_lng: from.lng, p_to_lat: to.lat, p_to_lng: to.lng, p_day: day,
    });
    setBusy(false);
    if (error) return setFailure(t.common.error);
    setResults((data as Departure[]).map((d) => ({ ...d, fare_minor: Number(d.fare_minor), fee_minor: Number(d.fee_minor) })));
  }, [from, to, day, t]);

  const autoSearched = useRef(false);
  useEffect(() => {
    if (autoSearched.current || !prefilled.current || !from || !to) return;
    autoSearched.current = true;
    void search();
  }, [from, to, search]);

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

  const s = t.transit;
  const upcoming = (tickets ?? []).filter((k) => k.status === "confirmed" && Date.parse(k.board_at) > Date.now() - 2 * 3_600_000);
  const dayName = (d: string, i: number) => (i === 0 ? s.today : i === 1 ? s.tomorrow : dayLabel(d, language));

  return (
    <Screen>
      {upcoming.length > 0 ? (
        <>
          <SectionTitle>{s.yourTickets}</SectionTitle>
          {upcoming.map((k) => (
            <Pressable key={k.booking_id} accessibilityRole="button"
              onPress={() => router.push({ pathname: "/transit/ticket/[id]", params: { id: k.booking_id } })}>
              <Card style={{ marginBottom: space.md }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
                  <Ionicons name="ticket-outline" size={22} color={c.brand} />
                  <Text style={[type.subheading, { color: c.text, flex: 1 }]}>{`${k.from_name} → ${k.to_name}`}</Text>
                  <Text style={[type.subheading, { color: c.brand, letterSpacing: 1 }]}>{k.reference}</Text>
                </View>
                <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>
                  {[formatKenyaDateTime(k.board_at, language), s.routeLabel(k.route_number, k.route_name), k.operator_name].join(" · ")}
                </Text>
              </Card>
            </Pressable>
          ))}
        </>
      ) : null}

      <Text style={[type.small, { color: c.textSoft, marginBottom: space.md }]}>{s.intro}</Text>
      <PlacePicker label={s.from} value={from} onChange={(p) => { setFrom(p); setResults(null); }} places={places} exclude={to ? [to.id] : []} />
      <PlacePicker label={s.to} value={to} onChange={(p) => { setTo(p); setResults(null); }} places={places} exclude={from ? [from.id] : []} />
      <ChipGroup<string> label={s.day} scroll value={day} onChange={(d) => { setDay(d); setResults(null); }}
        options={days.map((d, i) => ({ value: d, label: dayName(d, i) }))} />
      {failure ? <Notice tone="danger">{failure}</Notice> : null}
      <Button label={s.search} loading={busy} disabled={!from || !to} onPress={() => void search()} />

      {results ? (
        <>
          <SectionTitle>{s.results}</SectionTitle>
          {results.length === 0 ? <EmptyState icon="bus-outline" title={s.none} hint={s.noneHint} /> : null}
          {results.map((d) => {
            const walk = walkText(d.walk_from_m);
            return (
              <Pressable key={`${d.departure_id}-${d.from_seq}`} accessibilityRole="button"
                onPress={() => router.push({ pathname: "/transit/book", params: {
                  departure: d.departure_id, from: String(d.from_seq), to: String(d.to_seq), data: JSON.stringify(d) } })}>
                <Card style={{ marginBottom: space.md }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
                    <Ionicons name="bus-outline" size={22} color={c.brand} />
                    <Text style={[type.subheading, { color: c.text, flex: 1 }]}>{s.routeLabel(d.number, d.route_name)}</Text>
                    <Text style={[type.subheading, { color: c.text }]}>{formatMoney(d.fare_minor, d.currency)}</Text>
                  </View>
                  <Text style={[type.body, { color: c.text, marginTop: space.xs }]}>
                    {s.boardLine(d.from_name, kenyaTime(d.board_at), d.to_name, kenyaTime(d.alight_at))}
                  </Text>
                  <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>
                    {[s.kinds[d.kind], d.operator_name, d.operator_rating ? `★ ${Number(d.operator_rating).toFixed(1)}` : null,
                      s.seatsLeft(d.seats_left)].filter(Boolean).join(" · ")}
                  </Text>
                  {walk && from ? <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>{s.walk(walk, from.name)}</Text> : null}
                </Card>
              </Pressable>
            );
          })}
        </>
      ) : null}
    </Screen>
  );
}
