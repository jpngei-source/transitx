import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, Card, EmptyState, Loading, Notice, Screen, SectionTitle } from "../../components/ui";
import { NumberStepper } from "../../components/NumberStepper";
import { WhenPicker, resolveWhen, type When } from "../../components/WhenPicker";
import { PlacePicker } from "../../components/PlacePicker";
import { useAuth } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import { supabase } from "../../lib/supabase";
import { usePlaces } from "../../lib/places";
import { formatKenyaDateTime, formatMoney, kenyaDay, placeFromParam, placeParam, searchWindow, upcomingDays, type Place, type TimeSlot } from "../../lib/rides";
import { kenyaTime, walkText, type Departure, type MyTicket } from "../../lib/transit";
import { space, type, useColors } from "../../theme/tokens";

// Bus & matatu: the passenger's tickets, and a search for departures between two places. It works
// like Share a ride: "Right now" first for someone already at the stage, then quick day choices.
export default function Transit() {
  const c = useColors();
  const { t, language } = useI18n();
  const { session } = useAuth();
  const { places, failed: placesFailed, reload } = usePlaces();
  const days = useMemo(() => upcomingDays(new Date(), 14), []);
  const [from, setFrom] = useState<Place | null>(null);
  const [to, setTo] = useState<Place | null>(null);
  const [when, setWhen] = useState<When>("now");
  const [day, setDay] = useState(days[1]);
  const [slot, setSlot] = useState<TimeSlot>("any");
  const [seats, setSeats] = useState(1);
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

  const chosen = resolveWhen(when, days, day, slot);
  const search = useCallback(async () => {
    if (!supabase || !from || !to) return;
    const window = searchWindow(chosen.day, chosen.slot);
    if (!window) return setFailure(t.travel.slotOver);
    setBusy(true);
    setFailure(null);
    // The server searches one day at a time; "right now" late in the evening can run into tomorrow.
    const searchDays = [...new Set([kenyaDay(window.earliest), kenyaDay(window.latest)])];
    const answers = await Promise.all(searchDays.map((d) => supabase!.rpc("search_transit", {
      p_from_lat: from.lat, p_from_lng: from.lng, p_to_lat: to.lat, p_to_lng: to.lng, p_day: d,
    })));
    setBusy(false);
    if (answers.some((a) => a.error)) return setFailure(t.common.error);
    const found = answers.flatMap((a) => a.data as Departure[])
      .map((d) => ({ ...d, fare_minor: Number(d.fare_minor), fee_minor: Number(d.fee_minor) }))
      .filter((d) => { const at = Date.parse(d.board_at); return at >= window.earliest.getTime() && at <= window.latest.getTime() && d.seats_left >= seats; })
      .sort((a, b) => Date.parse(a.board_at) - Date.parse(b.board_at));
    setResults(found);
  }, [from, to, chosen.day, chosen.slot, seats, t]);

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
  const reset = () => setResults(null);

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
      <WhenPicker when={when} onWhen={(w) => { setWhen(w); reset(); }} days={days} day={day} onDay={(d) => { setDay(d); reset(); }}
        slot={slot} onSlot={(v) => { setSlot(v); reset(); }} nowHint={s.nowHint} />
      <NumberStepper label={t.travel.seats} value={seats} onChange={(n) => { setSeats(n); reset(); }} min={1} max={4}
        decreaseLabel={t.travel.fewerSeats} increaseLabel={t.travel.moreSeats} />
      {failure ? <Notice tone="danger">{failure}</Notice> : null}
      <Button label={s.search} loading={busy} disabled={!from || !to} onPress={() => void search()} />

      {results ? (
        <>
          <SectionTitle>{s.results}</SectionTitle>
          {results.length === 0 ? (
            <>
              <EmptyState icon="bus-outline" title={s.none} hint={when === "now" ? s.noneNowHint : s.noneHint} />
              <View style={{ gap: space.sm, marginBottom: space.lg }}>
                {when === "now" ? <Button variant="secondary" label={t.travel.tryLaterToday} onPress={() => { setWhen("today"); reset(); }} /> : null}
                {from && to ? (
                  <Button variant="secondary" label={s.tryShared} onPress={() => router.push({ pathname: "/travel/results",
                    params: { from: placeParam(from), to: placeParam(to), day: chosen.day, slot: chosen.slot, seats: String(seats) } })} />
                ) : null}
              </View>
            </>
          ) : null}
          {results.map((d) => {
            const walk = walkText(d.walk_from_m);
            return (
              <Pressable key={`${d.departure_id}-${d.from_seq}`} accessibilityRole="button"
                onPress={() => router.push({ pathname: "/transit/book", params: {
                  departure: d.departure_id, from: String(d.from_seq), to: String(d.to_seq), seats: String(seats), data: JSON.stringify(d) } })}>
                <Card style={{ marginBottom: space.md }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
                    <Ionicons name="bus-outline" size={22} color={c.brand} />
                    <Text style={[type.subheading, { color: c.text, flex: 1 }]}>{s.routeLabel(d.number, d.route_name)}</Text>
                    <Text style={[type.subheading, { color: c.text }]}>{formatMoney(d.fare_minor, d.currency)}</Text>
                  </View>
                  <Text style={[type.body, { color: c.text, marginTop: space.xs }]}>
                    {s.boardLine(d.from_name, when === "now" || when === "today" ? kenyaTime(d.board_at) : formatKenyaDateTime(d.board_at, language), d.to_name, kenyaTime(d.alight_at))}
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
