import { useCallback, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, Card, ChipGroup, EmptyState, Loading, Notice, Screen, TrustBadgeChip } from "../../components/ui";
import type { TrustBadge } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import { supabase } from "../../lib/supabase";
import { usePlaces } from "../../lib/places";
import {
  dayLabel, formatDistance, formatKenyaDateTime, formatMoney, placeFromParam, placeParam, searchWindow, sortMatches, type SortKey, type TimeSlot,
} from "../../lib/rides";
import { space, type, useColors } from "../../theme/tokens";

export type Match = {
  journey_id: string; driver_name: string; driver_badge: TrustBadge; vehicle: string; vehicle_category: string;
  origin_name: string; destination_name: string; departs_at: string; arrives_at: string;
  pickup_eta: string; dropoff_eta: string; seats_left: number; price_per_seat_minor: number; currency: string;
  pickup_distance_m: number; dropoff_distance_m: number; confidence: "scheduled" | "estimated"; score: number | string;
};

export default function Results() {
  const c = useColors();
  const { t, language } = useI18n();
  const params = useLocalSearchParams<{ from: string; to: string; day: string; slot: TimeSlot; seats: string }>();
  const { places } = usePlaces();
  const [rows, setRows] = useState<Match[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sort, setSort] = useState<SortKey>("best");

  // Memoised: a new object on every render would re-run the search endlessly.
  const from = useMemo(() => placeFromParam(params.from, places), [params.from, places]);
  const to = useMemo(() => placeFromParam(params.to, places), [params.to, places]);
  const seats = Number(params.seats) || 1;

  const load = useCallback(async () => {
    if (!supabase || !from || !to) return;
    const window = searchWindow(params.day, params.slot);
    if (!window) return setError(t.travel.slotOver);
    setError(null);
    const { data, error: e } = await supabase.rpc("search_journeys", {
      p_pickup_lat: from.lat, p_pickup_lng: from.lng, p_dropoff_lat: to.lat, p_dropoff_lng: to.lng,
      p_earliest: window.earliest.toISOString(), p_latest: window.latest.toISOString(), p_seats: seats,
    });
    if (e) return setError(e.message || t.common.error);
    setRows(data as Match[]);
  }, [from, to, params.day, params.slot, seats, t]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  if (!places) return <Loading />;
  if (!from || !to) return <Screen><Notice tone="danger">{t.common.error}</Notice></Screen>;
  if (!rows && !error) return <Loading />;

  const summary = `${from.name} → ${to.name}`;
  const sub = params.slot === "now"
    ? `${t.travel.slots.now} · ${t.drive.seatsCount(seats)}`
    : `${dayLabel(params.day, language)} · ${t.travel.slots[params.slot]} · ${t.drive.seatsCount(seats)}`;

  return (
    <Screen>
      <Pressable accessibilityRole="button" accessibilityHint={t.travel.changeSearch} onPress={() => router.back()}
        style={({ pressed }) => ({ opacity: pressed ? 0.8 : 1, marginBottom: space.lg })}>
        <Card>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.md }}>
            <View style={{ flex: 1 }}>
              <Text style={[type.subheading, { color: c.text }]}>{summary}</Text>
              <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>{sub}</Text>
            </View>
            <Ionicons name="options-outline" size={22} color={c.brand} />
          </View>
        </Card>
      </Pressable>

      {error ? (
        <>
          <Notice tone="danger">{error}</Notice>
          <Button label={t.common.retry} onPress={() => void load()} />
        </>
      ) : rows && rows.length === 0 ? (
        <>
          <EmptyState icon="car-outline" title={t.travel.noneTitle} hint={t.travel.noneHint} />
          {/* Nobody is sharing this route: offer a taxi, boda boda or tuk-tuk right now instead. */}
          <View style={{ gap: space.sm }}>
            <Button label={t.ondemand.tryNow} onPress={() => router.push({ pathname: "/ride/request", params: { from: placeParam(from!), to: placeParam(to!) } })} />
            {params.slot === "now" ? (
              <Button variant="secondary" label={t.travel.tryLaterToday}
                onPress={() => router.setParams({ slot: "any" })} />
            ) : null}
            <Button variant="secondary" label={t.travel.changeSearch} onPress={() => router.back()} />
          </View>
        </>
      ) : rows ? (
        <>
          <Text style={[type.small, { color: c.textMuted, marginBottom: space.sm }]}>{t.travel.found(rows.length)}</Text>
          <ChipGroup<SortKey> label={t.travel.sort} value={sort} onChange={setSort}
            options={(["best", "cheapest", "earliest"] as const).map((k) => ({ value: k, label: t.travel.sorts[k] }))} />
          {sortMatches(rows, sort).map((m) => (
            <Pressable
              key={m.journey_id}
              accessibilityRole="button"
              onPress={() => router.push({ pathname: "/travel/ride/[id]", params: { id: m.journey_id, from: placeParam(from), to: placeParam(to), seats: String(seats), eta: m.pickup_eta } })}
              style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1, marginBottom: space.md })}
            >
              <ResultCard m={m} />
            </Pressable>
          ))}
        </>
      ) : null}
    </Screen>
  );
}

function ResultCard({ m }: { m: Match }) {
  const c = useColors();
  const { t, language } = useI18n();
  const time = formatKenyaDateTime(m.pickup_eta, language).split(", ")[1];
  const arrive = formatKenyaDateTime(m.dropoff_eta, language).split(", ")[1];
  return (
    <Card>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", gap: space.md }}>
        <View style={{ flex: 1 }}>
          <Text style={[type.heading, { color: c.text }]}>{time}</Text>
          <Text style={[type.small, { color: c.textMuted }]}>{t.travel.arrives(arrive)}</Text>
        </View>
        <View style={{ alignItems: "flex-end" }}>
          <Text style={[type.heading, { color: c.text }]}>{formatMoney(m.price_per_seat_minor, m.currency)}</Text>
          <Text style={[type.small, { color: c.textMuted }]}>{t.travel.seatsLeft(m.seats_left)}</Text>
        </View>
      </View>
      <Text style={[type.body, { color: c.text, marginTop: space.md }]}>{`${m.origin_name} → ${m.destination_name}`}</Text>
      <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>{t.travel.meet(formatDistance(m.pickup_distance_m))}</Text>
      <Text style={[type.small, { color: c.textSoft }]}>{t.travel.leave(formatDistance(m.dropoff_distance_m))}</Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm, marginTop: space.md, flexWrap: "wrap" }}>
        <Text style={[type.small, { color: c.text, fontWeight: "600" }]}>{m.driver_name}</Text>
        <TrustBadgeChip badge={m.driver_badge} />
        <Text style={[type.small, { color: c.textMuted }]}>{m.vehicle}</Text>
      </View>
      {m.confidence === "estimated" ? (
        <Text style={[type.caption, { color: c.textMuted, marginTop: space.sm }]}>{t.travel.estimated}</Text>
      ) : null}
    </Card>
  );
}
