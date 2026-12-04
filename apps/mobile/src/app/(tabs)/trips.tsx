import { useCallback, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, Card, EmptyState, Loading, Notice, Screen, SectionTitle } from "../../components/ui";
import { useAuth } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import type { Strings } from "../../i18n/en";
import { isBackendConfigured, supabase } from "../../lib/supabase";
import { formatKenyaDateTime, formatMoney } from "../../lib/rides";
import { ACTIVE_RIDE, CLASS_ICONS, type RideStatus } from "../../lib/ondemand";
import type { VehicleClass } from "../../i18n/en";
import { space, type, useColors } from "../../theme/tokens";

type BookingStatus = keyof Strings["travel"]["statuses"];
type JourneyStatus = keyof Strings["drive"]["statuses"];
type Item =
  | { kind: "booking"; id: string; journeyId: string; title: string; at: string; status: BookingStatus; detail: string; live: boolean }
  | { kind: "journey"; id: string; journeyId: string; title: string; at: string; status: JourneyStatus; detail: string; live: boolean }
  | { kind: "ride"; id: string; journeyId: string; title: string; at: string; status: RideStatus; detail: string; live: boolean; cls: VehicleClass; driving: boolean };

type BookingRow = {
  id: string; status: BookingStatus; seats: number; pickup_name: string; dropoff_name: string; pickup_eta: string;
  total_minor: number; currency: string; journey: { id: string; status: JourneyStatus } | null;
};
type ToRate = { id: string; ride: boolean; other_name: string; origin_name: string; destination_name: string };
type BookingToRate = { booking_id: string; other_name: string; origin_name: string; destination_name: string };
type RideToRate = { ride_id: string; other_name: string; pickup_name: string; dropoff_name: string };
type RideRow = {
  id: string; vehicle_class: VehicleClass; pickup_name: string; dropoff_name: string; fare_minor: number; currency: string;
  status: RideStatus; requested_at: string; driver_id: string | null;
};
type JourneyRow = {
  id: string; origin_name: string; destination_name: string; departs_at: string; arrives_at: string; status: JourneyStatus;
  seats_total: number; seats_booked: number;
};

// Everything the person is travelling on or driving, upcoming first.
export default function Trips() {
  const c = useColors();
  const { t, language } = useI18n();
  const { session } = useAuth();
  const [items, setItems] = useState<Item[] | null>(null);
  const [toRate, setToRate] = useState<ToRate[]>([]);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    if (!supabase || !session) return;
    setFailed(false);
    const uid = session.user.id;
    const [b, j, r, rr, rd] = await Promise.all([
      supabase.from("bookings")
        .select("id, status, seats, pickup_name, dropoff_name, pickup_eta, total_minor, currency, journey:journeys(id, status)")
        .eq("passenger_id", uid).order("pickup_eta", { ascending: false }).limit(50),
      supabase.from("journeys")
        .select("id, origin_name, destination_name, departs_at, arrives_at, status, seats_total, seats_booked")
        .eq("driver_id", uid).order("departs_at", { ascending: false }).limit(50),
      supabase.rpc("trips_to_rate"),
      supabase.rpc("rides_to_rate"),
      supabase.from("rides")
        .select("id, vehicle_class, pickup_name, dropoff_name, fare_minor, currency, status, requested_at, driver_id")
        .or(`passenger_id.eq.${uid},driver_id.eq.${uid}`).order("requested_at", { ascending: false }).limit(50),
    ]);
    setToRate([
      ...((rr.data as RideToRate[] | null) ?? []).map((x) => ({
        id: x.ride_id, ride: true, other_name: x.other_name, origin_name: x.pickup_name, destination_name: x.dropoff_name,
      })),
      ...((r.data as BookingToRate[] | null) ?? []).map((x) => ({ ...x, id: x.booking_id, ride: false })),
    ]);
    if (b.error || j.error || rd.error) return setFailed(true);
    const now = Date.now();
    const bookings: Item[] = (b.data as unknown as BookingRow[]).map((r) => ({
      kind: "booking", id: r.id, journeyId: r.journey?.id ?? "", title: `${r.pickup_name} → ${r.dropoff_name}`, at: r.pickup_eta,
      status: r.status, detail: `${t.drive.seatsCount(r.seats)} · ${formatMoney(r.total_minor, r.currency)}`,
      live: (r.status === "requested" || r.status === "confirmed") && Date.parse(r.pickup_eta) > now - 6 * 3_600_000,
    }));
    const journeys: Item[] = (j.data as JourneyRow[]).map((r) => ({
      kind: "journey", id: r.id, journeyId: r.id, title: `${r.origin_name} → ${r.destination_name}`, at: r.departs_at,
      status: r.status, detail: t.drive.seatsSummary(r.seats_booked, r.seats_total),
      live: (r.status === "scheduled" || r.status === "in_progress") && Date.parse(r.arrives_at) > now,
    }));
    const rides: Item[] = (rd.data as RideRow[]).map((r) => ({
      kind: "ride", id: r.id, journeyId: r.id, title: `${r.pickup_name} → ${r.dropoff_name}`, at: r.requested_at,
      status: r.status, detail: `${t.ondemand.classes[r.vehicle_class]} · ${formatMoney(r.fare_minor, r.currency)}`,
      live: ACTIVE_RIDE.includes(r.status), cls: r.vehicle_class, driving: r.driver_id === uid,
    }));
    setItems([...rides, ...bookings, ...journeys]);
  }, [session, t]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  if (!session) {
    return (
      <Screen title={t.trips.title}>
        <EmptyState icon="receipt-outline" title={t.trips.empty} hint={t.trips.emptyHint} />
        {isBackendConfigured ? <Button label={t.account.signIn} onPress={() => router.push("/sign-in")} /> : null}
      </Screen>
    );
  }
  if (failed) {
    return (
      <Screen title={t.trips.title}>
        <Notice tone="danger">{t.common.error}</Notice>
        <Button label={t.common.retry} onPress={() => void load()} />
      </Screen>
    );
  }
  if (!items) return <Loading />;

  const upcoming = items.filter((i) => i.live).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const past = items.filter((i) => !i.live).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 30);

  const open = (i: Item) =>
    i.kind === "ride"
      ? router.push({ pathname: "/ride/[id]", params: { id: i.id } })
      : i.kind === "journey"
        ? router.push({ pathname: "/drive/journey/[id]", params: { id: i.journeyId } })
        : router.push({ pathname: "/travel/ride/[id]", params: { id: i.journeyId } });

  const row = (i: Item) => {
    const statusText = i.kind === "booking" ? t.travel.statuses[i.status] : i.kind === "ride" ? t.ondemand.statuses[i.status] : t.drive.statuses[i.status];
    const tone = (i.kind === "booking" && i.status === "confirmed") || (i.kind === "ride" && i.live && i.status !== "searching") ? c.success
      : (i.kind === "booking" && i.status === "requested") || (i.kind === "ride" && i.status === "searching") ? c.warning : c.textMuted;
    const icon = i.kind === "ride" ? CLASS_ICONS[i.cls] : i.kind === "journey" ? "car-sport-outline" : "person-outline";
    const driving = i.kind === "journey" || (i.kind === "ride" && i.driving);
    return (
      <Pressable key={`${i.kind}-${i.id}`} accessibilityRole="button" onPress={() => open(i)}
        style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1, marginBottom: space.md })}>
        <Card style={{ opacity: i.live ? 1 : 0.7 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.md }}>
            <Ionicons name={icon} size={22} color={c.brand} />
            <View style={{ flex: 1 }}>
              <Text style={[type.subheading, { color: c.text }]}>{i.title}</Text>
              <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>{formatKenyaDateTime(i.at, language)}</Text>
              <Text style={[type.small, { color: c.textMuted }]}>{driving ? `${t.trips.asDriver} · ${i.detail}` : i.detail}</Text>
            </View>
            <Text style={[type.caption, { color: tone, maxWidth: 110, textAlign: "right" }]}>{statusText}</Text>
          </View>
        </Card>
      </Pressable>
    );
  };

  return (
    <Screen title={t.trips.title}>
      {items.length === 0 ? (
        <>
          <EmptyState icon="receipt-outline" title={t.trips.empty} hint={t.trips.emptyHint} />
          <View style={{ gap: space.sm }}>
            <Button label={t.trips.findRide} onPress={() => router.push("/travel/search")} />
            <Button variant="secondary" label={t.ondemand.tryNow} onPress={() => router.push("/ride/request")} />
          </View>
        </>
      ) : (
        <>
          {toRate.length ? <SectionTitle>{t.trips.toRate}</SectionTitle> : null}
          {toRate.map((r) => (
            <Pressable key={`rate-${r.id}`} accessibilityRole="button"
              onPress={() => router.push({ pathname: "/rate/[booking]", params: { booking: r.id, name: r.other_name, ...(r.ride ? { ride: "1" } : {}) } })}
              style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1, marginBottom: space.md })}>
              <Card>
                <View style={{ flexDirection: "row", alignItems: "center", gap: space.md }}>
                  <Ionicons name="star-outline" size={22} color={c.warning} />
                  <View style={{ flex: 1 }}>
                    <Text style={[type.subheading, { color: c.text }]}>{t.trips.rateWith(r.other_name)}</Text>
                    <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>{`${r.origin_name} → ${r.destination_name}`}</Text>
                  </View>
                  <Ionicons name="chevron-forward" size={18} color={c.textMuted} />
                </View>
              </Card>
            </Pressable>
          ))}
          {upcoming.length ? <SectionTitle>{t.trips.upcoming}</SectionTitle> : null}
          {upcoming.map(row)}
          {past.length ? <SectionTitle>{t.trips.past}</SectionTitle> : null}
          {past.map(row)}
        </>
      )}
    </Screen>
  );
}
