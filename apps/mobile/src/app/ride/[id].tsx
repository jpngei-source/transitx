import { useCallback, useEffect, useState } from "react";
import { Alert, Linking, Platform, Text, View } from "react-native";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, Card, Loading, Notice, Screen, TrustBadgeChip } from "../../components/ui";
import { useAuth, type TrustBadge } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import type { VehicleClass } from "../../i18n/en";
import { supabase, uniqueTopic } from "../../lib/supabase";
import { displayPlate, formatDistance, formatMoney } from "../../lib/rides";
import { ACTIVE_RIDE, etaMinutes, minutes, secondsLeft, type RideStatus } from "../../lib/ondemand";
import { space, type, useColors } from "../../theme/tokens";
import { CLASS_ART, VehicleArt } from "../../components/VehicleArt";
import { LiveMap } from "../../components/LiveMap";
import { useDriversNear } from "../../lib/useDriversNear";
import { watchPosition, type Point } from "../../lib/location";
import { distanceM } from "../../lib/rides";
import { openDirections } from "../../lib/navigation";

type Ride = {
  ride_id: string; status: RideStatus; my_role: "passenger" | "driver"; vehicle_class: VehicleClass;
  pickup_name: string; pickup_note: string | null; dropoff_name: string; distance_m: number; duration_s: number;
  fare_minor: number; currency: string; night: boolean; requested_at: string; search_expires_at: string;
  passenger_name: string; passenger_phone: string | null; driver_id: string | null; driver_name: string | null;
  driver_badge: TrustBadge | null; driver_phone: string | null; vehicle: string | null; plate: string | null;
  driver_lat: number | null; driver_lng: number | null; driver_distance_m: number | null; pickup_lat: number; pickup_lng: number; dropoff_lat: number; dropoff_lng: number;
};

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

function confirm(title: string, body: string, ok: string, keep: string, run: () => void) {
  if (Platform.OS === "web") {
    // eslint-disable-next-line no-alert
    if (globalThis.confirm?.(`${title}\n${body}`)) run();
    return;
  }
  Alert.alert(title, body, [{ text: keep, style: "cancel" }, { text: ok, style: "destructive", onPress: run }]);
}

// One on-demand ride, live, for the passenger who asked for it or the driver who took it.
// It refreshes on every change to the ride and every few seconds, so the driver's distance stays current.
export default function LiveRide() {
  const c = useColors();
  const { t } = useI18n();
  const { session } = useAuth();
  const { id } = useLocalSearchParams<{ id: string }>();
  const [ride, setRide] = useState<Ride | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [me, setMe] = useState<Point | null>(null);

  const load = useCallback(async () => {
    if (!supabase || !session || !id) return;
    const { data, error } = await supabase.rpc("ride_details", { p_ride: id });
    const row = (data as Ride[] | null)?.[0];
    if (error || !row) return setFailed(true);
    setFailed(false);
    setRide(row);
  }, [session, id]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const active = ride ? ACTIVE_RIDE.includes(ride.status) : false;

  // Live: Realtime for status changes, a short poll for the driver's position, a clock for the countdown.
  useEffect(() => {
    if (!supabase || !id || !active) return;
    const client = supabase;
    const channel = client
      .channel(uniqueTopic(`ride-${id}`))
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "rides", filter: `id=eq.${id}` }, () => void load())
      .subscribe();
    const poll = setInterval(() => void load(), 5000);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
      void client.removeChannel(channel);
    };
  }, [id, active, load]);

  // While the ride is on: the driver's phone keeps their position fresh for the passenger, and during the
  // trip the passenger's own phone shows where they are against the drop-off.
  const role = ride?.my_role;
  const status = ride?.status;
  const tracking = role === "driver" ? active && status !== "searching" : status === "in_progress";
  useEffect(() => {
    if (!tracking || !supabase) return;
    let cancelled = false;
    let stop: (() => void) | null = null;
    void watchPosition((p) => {
      setMe(p);
      if (role === "driver") void supabase!.rpc("update_driver_location", { p_lat: p.lat, p_lng: p.lng, p_location_name: null });
    }, 10_000, 20).then((s) => { if (cancelled) s(); else stop = s; });
    return () => { cancelled = true; stop?.(); };
  }, [tracking, role]);

  if (!session) return <Screen><Notice>{t.common.signInRequired}</Notice></Screen>;
  if (failed && !ride) {
    return (
      <Screen>
        <Notice tone="danger">{t.common.error}</Notice>
        <Button label={t.common.retry} onPress={() => void load()} />
      </Screen>
    );
  }
  if (!ride) return <Loading />;

  const isDriver = ride.my_role === "driver";
  const fare = formatMoney(ride.fare_minor, ride.currency);
  const driverName = ride.driver_name ?? "";

  const run = async (fn: () => PromiseLike<{ error: { message?: string } | null }>) => {
    setBusy(true);
    setFailure(null);
    const { error } = await fn();
    setBusy(false);
    if (error) setFailure(error.message || t.common.error);
    await load();
  };
  const advance = (to: RideStatus) => void run(() => supabase!.rpc("advance_ride", { p_ride: ride.ride_id, p_to: to }));
  const cancel = () =>
    confirm(
      isDriver ? t.ondemand.driverCancel : t.ondemand.cancelConfirmTitle,
      isDriver ? t.ondemand.driverCancelHint : t.ondemand.cancelConfirmBody,
      isDriver ? t.ondemand.driverCancel : t.ondemand.cancel,
      t.ondemand.keep,
      () => void run(async () => {
        const res = await supabase!.rpc("cancel_ride", { p_ride: ride.ride_id, p_reason: null });
        if (!res.error && isDriver) router.replace("/drive/online");
        return res;
      }),
    );
  const openSafety = () => router.push({ pathname: "/safety/[journey]", params: { journey: ride.ride_id, ride: "1" } });
  const rate = () => router.push({
    pathname: "/rate/[booking]",
    params: { booking: ride.ride_id, ride: "1", name: isDriver ? ride.passenger_name : driverName },
  });

  // The headline for each status, worded for whoever is looking.
  const headline = (() => {
    switch (ride.status) {
      case "searching": return { icon: "search-outline" as const, title: t.ondemand.searching, hint: t.ondemand.searchingHint };
      case "accepted":
        return isDriver
          ? { icon: "navigate-outline" as const, title: t.ondemand.headToPickup, hint: ride.pickup_name }
          : {
            icon: "navigate-outline" as const, title: t.ondemand.accepted(driverName),
            hint: ride.driver_distance_m != null
              ? t.ondemand.away(formatDistance(ride.driver_distance_m), etaMinutes(ride.driver_distance_m)) : undefined,
          };
      case "arrived":
        return isDriver
          ? { icon: "location-outline" as const, title: t.ondemand.waitingFor(ride.passenger_name), hint: ride.pickup_name }
          : { icon: "location-outline" as const, title: t.ondemand.arrived(driverName), hint: t.ondemand.arrivedHint };
      case "in_progress": return { icon: "car-outline" as const, title: t.ondemand.inProgress(ride.dropoff_name), hint: undefined };
      case "completed": return { icon: "checkmark-circle-outline" as const, title: t.ondemand.completed, hint: isDriver ? t.ondemand.collect(fare) : undefined };
      case "no_driver": return { icon: "time-outline" as const, title: t.ondemand.noDriver, hint: t.ondemand.noDriverHint };
      case "cancelled_by_driver": return { icon: "close-circle-outline" as const, title: t.ondemand.statuses.cancelled_by_driver, hint: isDriver ? undefined : t.ondemand.driverCancelledHint };
      default: return { icon: "close-circle-outline" as const, title: t.ondemand.cancelled, hint: undefined };
    }
  })();

  const left = ride.status === "searching" ? secondsLeft(ride.search_expires_at, now) : 0;
  const tone = ride.status === "no_driver" || ride.status === "cancelled_by_passenger" || ride.status === "cancelled_by_driver" ? c.textMuted : c.brand;
  const phone = isDriver ? ride.passenger_phone : ride.driver_phone;
  const showPerson = isDriver || (ride.driver_name && ride.status !== "searching");

  return (
    <Screen>
      <Card>
        <View style={{ flexDirection: "row", gap: space.md, alignItems: "center" }}>
          <Ionicons name={headline.icon} size={34} color={tone} />
          <View style={{ flex: 1 }}>
            <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={[type.heading, { color: c.text }]}>{headline.title}</Text>
            {headline.hint ? <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>{headline.hint}</Text> : null}
          </View>
        </View>
        {ride.status === "searching" ? (
          <Text style={[type.small, { color: c.textMuted, marginTop: space.md }]}>{t.ondemand.searchEndsIn(clock(left))}</Text>
        ) : null}
      </Card>

      {ride.status === "searching" && !isDriver ? (
        <View style={{ marginTop: space.md }}>
          <SearchMap pickup={{ lat: ride.pickup_lat, lng: ride.pickup_lng }} vehicleClass={ride.vehicle_class} />
        </View>
      ) : null}
      {!isDriver && (ride.status === "accepted" || ride.status === "arrived") && ride.driver_lat !== null && ride.driver_lng !== null ? (
        <View style={{ marginTop: space.md }}>
          <LiveMap center={{ lat: ride.pickup_lat, lng: ride.pickup_lng }} pickup={{ lat: ride.pickup_lat, lng: ride.pickup_lng }}
            myDriver={{ lat: ride.driver_lat, lng: ride.driver_lng, label: driverName || undefined }} showSummary={false} />
          <Text style={[type.small, { color: c.textMuted, marginTop: -space.sm }]}>{t.ondemand.map.liveNote}</Text>
        </View>
      ) : null}

      {!isDriver && ride.status === "in_progress" ? (
        <View style={{ marginTop: space.md }}>
          <LiveMap center={me ?? { lat: ride.pickup_lat, lng: ride.pickup_lng }} pickup={{ lat: ride.pickup_lat, lng: ride.pickup_lng }}
            dropoff={{ lat: ride.dropoff_lat, lng: ride.dropoff_lng }} showSummary={false} />
          <Text style={[type.subheading, { color: c.text, marginTop: -space.sm }]}>
            {me ? t.ondemand.inTrip.toGo(formatDistance(distanceM(me, { lat: ride.dropoff_lat, lng: ride.dropoff_lng })), ride.dropoff_name)
              : t.ondemand.inTrip.onTheWay(ride.dropoff_name)}
          </Text>
          <Text style={[type.small, { color: c.textMuted, marginTop: space.xs, marginBottom: space.sm }]}>{t.ondemand.inTrip.hint}</Text>
          <Button variant="secondary" label={t.ondemand.inTrip.follow} onPress={() => openDirections(ride.dropoff_lat, ride.dropoff_lng)} />
        </View>
      ) : null}

      {showPerson ? (
        <Card style={{ marginTop: space.md }}>
          <Text style={[type.caption, { color: c.textMuted }]}>{isDriver ? t.ondemand.passengerLabel : t.ondemand.driverLabel}</Text>
          <Text style={[type.subheading, { color: c.text, marginTop: space.xs }]}>{isDriver ? ride.passenger_name : driverName}</Text>
          {!isDriver && ride.driver_badge ? <View style={{ marginTop: space.xs }}><TrustBadgeChip badge={ride.driver_badge} /></View> : null}
          {!isDriver && ride.vehicle ? (
            <Text style={[type.body, { color: c.textSoft, marginTop: space.sm }]}>{ride.vehicle}</Text>
          ) : null}
          {!isDriver && ride.plate ? (
            <Text accessibilityLabel={ride.plate.split("").join(" ")}
              style={[type.title, { color: c.text, letterSpacing: 1.5, marginTop: space.xs }]}>{displayPlate(ride.plate)}</Text>
          ) : null}
          {phone && active ? (
            <View style={{ marginTop: space.md }}>
              <Button variant="secondary" label={isDriver ? t.ondemand.callPassenger : t.ondemand.callDriver}
                onPress={() => void Linking.openURL(`tel:+${phone.replace(/^\+/, "")}`)} />
            </View>
          ) : null}
        </Card>
      ) : null}

      <Card style={{ marginTop: space.md }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
          <VehicleArt kind={CLASS_ART[ride.vehicle_class]} width={48} />
          <Text style={[type.subheading, { color: c.text, flex: 1 }]}>{t.ondemand.classes[ride.vehicle_class]}</Text>
          <Text style={[type.subheading, { color: c.text }]}>{fare}</Text>
        </View>
        <Text style={[type.body, { color: c.text, marginTop: space.md }]}>{`${ride.pickup_name} → ${ride.dropoff_name}`}</Text>
        {ride.pickup_note ? <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>{t.ondemand.note(ride.pickup_note)}</Text> : null}
        <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>
          {`${formatDistance(ride.distance_m)} · ${t.ondemand.minutes(minutes(ride.duration_s))}${ride.night ? ` · ${t.ondemand.nightNote}` : ""}`}
        </Text>
        {!isDriver && active ? <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>{t.ondemand.payNote}</Text> : null}
      </Card>

      {failure ? <View style={{ marginTop: space.md }}><Notice tone="danger">{failure}</Notice></View> : null}

      <View style={{ gap: space.sm, marginTop: space.lg }}>
        {isDriver && ride.status === "accepted" ? (
          <>
            <Button variant="secondary" label={t.ondemand.directions} onPress={() => openDirections(ride.pickup_lat, ride.pickup_lng)} />
            <Button label={t.ondemand.markArrived} loading={busy} onPress={() => advance("arrived")} />
          </>
        ) : null}
        {isDriver && ride.status === "arrived" ? <Button label={t.ondemand.startRide} loading={busy} onPress={() => advance("in_progress")} /> : null}
        {isDriver && ride.status === "in_progress" ? (
          <>
            <Button variant="secondary" label={t.ondemand.directionsDrop} onPress={() => openDirections(ride.dropoff_lat, ride.dropoff_lng)} />
            <Text style={[type.small, { color: c.textSoft }]}>{t.ondemand.collect(fare)}</Text>
            <Button label={t.ondemand.completeRide} loading={busy} onPress={() => advance("completed")} />
          </>
        ) : null}

        {ride.status === "completed" ? <Button label={isDriver ? t.ondemand.ratePassenger : t.ondemand.rate} onPress={rate} /> : null}
        {ride.status === "completed" && isDriver ? <Button variant="secondary" label={t.ondemand.drive} onPress={() => router.replace("/drive/online")} /> : null}
        {!isDriver && (ride.status === "no_driver" || ride.status === "cancelled_by_passenger" || ride.status === "cancelled_by_driver") ? (
          <Button label={ride.status === "no_driver" ? t.ondemand.tryAgain : t.ondemand.bookAgain}
            onPress={() => router.replace({ pathname: "/ride/request", params: { class: ride.vehicle_class } })} />
        ) : null}

        {ride.status !== "searching" && active ? <Button variant="quiet" label={t.safety.open} onPress={openSafety} /> : null}
        {(!isDriver && ["searching", "accepted", "arrived"].includes(ride.status)) || (isDriver && ["accepted", "arrived"].includes(ride.status)) ? (
          <Button variant="quiet" label={isDriver ? t.ondemand.driverCancel : t.ondemand.cancel} disabled={busy} onPress={cancel} />
        ) : null}
      </View>
    </Screen>
  );
}

/** While the search runs, the passenger sees the drivers around their pickup on the map. */
function SearchMap({ pickup, vehicleClass }: { pickup: { lat: number; lng: number }; vehicleClass: VehicleClass }) {
  const drivers = useDriversNear(pickup, vehicleClass);
  return <LiveMap center={pickup} pickup={pickup} drivers={drivers} />;
}
