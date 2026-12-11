import { useCallback, useEffect, useState } from "react";
import { Linking, Pressable, Text, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import { Button, Card, ChipGroup, EmptyState, Loading, Notice, Screen, SectionTitle } from "../../components/ui";
import { PlacePicker } from "../../components/PlacePicker";
import { useAuth } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import type { VehicleClass } from "../../i18n/en";
import { supabase, uniqueTopic } from "../../lib/supabase";
import { usePlaces } from "../../lib/places";
import { currentPosition } from "../../lib/location";
import { usePresence } from "../../lib/presence";
import { backgroundAvailable, backgroundPermission } from "../../lib/backgroundLocation";
import { displayPlate, formatDistance, formatKenyaDateTime, formatMoney, type Place } from "../../lib/rides";
import { minutes } from "../../lib/ondemand";
import { CLASS_ART, VehicleArt } from "../../components/VehicleArt";
import { inboxChanged } from "../../lib/inbox";
import { feeProblem, type FeeProblem } from "../../lib/wallet";
import { isRestricted } from "../../lib/fees";
import type { OpenQuoteRequest } from "../../lib/quotes";
import { DriverQuotes } from "../../components/DriverQuotes";
import { radius, space, type, useColors } from "../../theme/tokens";

type Status = {
  online: boolean; online_until: string | null; vehicle_id: string | null; vehicle_class: VehicleClass | null;
  location_name: string | null; lat: number | null; lng: number | null; located_at: string | null;
  current_ride: string | null; can_drive: boolean;
};
type Vehicle = { id: string; category: string; make: string; model: string; colour: string; plate: string };
type Request = {
  ride_id: string; vehicle_class: VehicleClass; pickup_name: string; pickup_note: string | null; dropoff_name: string;
  distance_m: number; duration_s: number; fare_minor: number; currency: string; night: boolean; pickup_distance_m: number;
  passenger_name: string; passenger_rating: string | null; passenger_ratings: number;
  fee_minor: number; passenger_fee_ready: boolean;
};

const classOf = (category: string): VehicleClass => (category === "motorbike" || category === "tuktuk" ? category : "car");

// Driving on demand: go online from wherever you are, see requests near you, accept one, and only then set off.
export default function DriveOnline() {
  const c = useColors();
  const { t, language } = useI18n();
  const { session } = useAuth();
  const { places } = usePlaces();
  const [status, setStatus] = useState<Status | null>(null);
  const [vehicles, setVehicles] = useState<Vehicle[] | null>(null);
  const [requests, setRequests] = useState<Request[]>([]);
  const [quoteRequests, setQuoteRequests] = useState<OpenQuoteRequest[]>([]);
  const [vehicle, setVehicle] = useState<string | null>(null);
  const [area, setArea] = useState<Place | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [locationOff, setLocationOff] = useState(false);
  const [feeIssue, setFeeIssue] = useState<{ ride: string; problem: Exclude<FeeProblem, null> } | null>(null);
  const presence = usePresence();

  const load = useCallback(async () => {
    if (!supabase || !session) return;
    const [s, v] = await Promise.all([
      supabase.rpc("my_driver_status"),
      supabase.from("vehicles").select("id, category, make, model, colour, plate").eq("owner_id", session.user.id).eq("active", true).not("category", "in", "(light_truck,lorry,trailer,matatu,bus)").order("created_at"),
    ]);
    const st = (s.data as Status[] | null)?.[0];
    if (s.error || v.error || !st) return setFailed(true);
    setFailed(false);
    setStatus(st);
    const list = v.data as Vehicle[];
    setVehicles(list);
    setVehicle((cur) => cur ?? st.vehicle_id ?? list[0]?.id ?? null);
    if (st.online && !st.current_ride) {
      const [r, q] = await Promise.all([supabase.rpc("open_ride_requests"), supabase.rpc("open_quote_requests")]);
      setRequests(r.error ? [] : (r.data as Request[]));
      setQuoteRequests(q.error ? [] : (q.data as OpenQuoteRequest[]));
    } else {
      setRequests([]);
      setQuoteRequests([]);
    }
  }, [session]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const online = !!status?.online;

  // While online: new requests arrive as notifications (Realtime) and through a short poll, in case a push is missed.
  useEffect(() => {
    if (!supabase || !session || !online) return;
    const client = supabase;
    const channel = client
      .channel(uniqueTopic(`driver-${session.user.id}`))
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "notifications", filter: `user_id=eq.${session.user.id}` },
        () => { void load(); inboxChanged(); })
      .subscribe();
    const poll = setInterval(() => void load(), 8000);
    return () => { clearInterval(poll); void client.removeChannel(channel); };
  }, [online, session, load]);

  // Checking in and following the rider's GPS position happen app-wide (lib/presence), so a rider who
  // opens another screen stays reachable; this screen only tells it when the status changes.

  if (!session) return <Screen><Notice>{t.common.signInRequired}</Notice></Screen>;
  if (failed) {
    return (
      <Screen>
        <Notice tone="danger">{t.common.error}</Notice>
        <Button label={t.common.retry} onPress={() => void load()} />
      </Screen>
    );
  }
  if (!status || !vehicles || !places) return <Loading />;

  const act = async (key: string, fn: () => PromiseLike<{ error: { message?: string } | null }>) => {
    setBusy(key);
    setFailure(null);
    const { error } = await fn();
    setBusy(null);
    if (error) setFailure(error.message || t.common.error);
    await Promise.all([load(), presence.refresh()]);
    return !error;
  };

  // Where the driver is waiting: the phone's position if allowed, otherwise the area they picked.
  const position = async () => {
    const here = await currentPosition();
    if (here) return { ...here, name: null as string | null, gps: true };
    setLocationOff(true);
    return area ? { lat: area.lat, lng: area.lng, name: area.name, gps: false } : null;
  };

  const goOnline = async () => {
    if (!vehicle) return;
    setBusy("online");
    setLocationOff(false);
    const p = area ? { lat: area.lat, lng: area.lng, name: area.name, gps: false } : await position();
    setBusy(null);
    if (!p) return setFailure(t.ondemand.locationNeeded);
    await act("online", () => supabase!.rpc("go_online", { p_vehicle: vehicle, p_lat: p.lat, p_lng: p.lng, p_location_name: p.name }));
  };

  const updateLocation = async () => {
    setBusy("location");
    const p = await position();
    setBusy(null);
    if (!p) return setFailure(t.ondemand.locationNeeded);
    await act("location", () => supabase!.rpc("update_driver_location", { p_lat: p.lat, p_lng: p.lng, p_location_name: p.name }));
  };

  const accept = async (ride: string, payBoth = false) => {
    setBusy(ride);
    setFailure(null);
    setFeeIssue(null);
    const { error } = await supabase!.rpc("accept_ride", { p_ride: ride, p_pay_both: payBoth });
    setBusy(null);
    if (error) {
      const problem = feeProblem(error);
      if (problem) return setFeeIssue({ ride, problem });
      setFailure(/taken|ended|not available/i.test(error.message) ? t.ondemand.taken : error.message || t.common.error);
      return load();
    }
    router.push({ pathname: "/ride/[id]", params: { id: ride } });
  };

  if (!status.can_drive) {
    return (
      <Screen>
        <Card>
          <Text accessibilityRole="header" style={[type.heading, { color: c.text, marginBottom: space.sm }]}>{t.ondemand.drive}</Text>
          <Text style={[type.body, { color: c.textSoft, marginBottom: space.md }]}>{t.ondemand.driveIntro}</Text>
          <Notice>{t.ondemand.needChecks}</Notice>
          <Button label={t.drive.continueVerification}
            onPress={() => router.push({ pathname: "/verification/[capability]", params: { capability: "drive_commercial_passengers" } })} />
        </Card>
      </Screen>
    );
  }

  const lapsed = !status.online && status.online_until && Date.parse(status.online_until) <= Date.now();
  const current = vehicles.find((v) => v.id === status.vehicle_id);

  return (
    <Screen>
      <Card style={online ? { borderColor: c.success, backgroundColor: c.successSoft } : undefined}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
          <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: online ? c.success : c.textMuted }} />
          <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={[type.heading, { color: c.text }]}>
            {online ? t.ondemand.onlineNow : t.ondemand.offlineNow}
          </Text>
        </View>
        {online ? (
          <>
            <Text style={[type.small, { color: c.textSoft, marginTop: space.sm }]}>
              {t.ondemand.onlineUntil(formatKenyaDateTime(status.online_until!, language))}
            </Text>
            {current ? (
              <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>
                {`${t.ondemand.classes[classOf(current.category)]} · ${displayPlate(current.plate)}${status.location_name ? ` · ${status.location_name}` : ""}`}
              </Text>
            ) : null}
          </>
        ) : (
          <Text style={[type.body, { color: c.textSoft, marginTop: space.sm }]}>{t.ondemand.driveIntro}</Text>
        )}
      </Card>

      {lapsed ? <View style={{ marginTop: space.md }}><Notice tone="warning">{t.ondemand.expired}</Notice></View> : null}
      {failure ? <View style={{ marginTop: space.md }}><Notice tone="danger">{failure}</Notice></View> : null}
      {failure && isRestricted(failure) ? <Button variant="quiet" label={t.standing.seeStanding} onPress={() => router.push("/standing")} /> : null}

      {!online ? (
        vehicles.length === 0 ? (
          <View style={{ marginTop: space.lg }}>
            <Notice>{t.ondemand.noVehicle}</Notice>
            <Button label={t.drive.addVehicle} onPress={() => router.push("/drive/vehicles")} />
          </View>
        ) : (
          <View style={{ marginTop: space.lg }}>
            <ChipGroup<string> label={t.ondemand.vehicle} value={vehicle} onChange={setVehicle}
              options={vehicles.map((v) => ({ value: v.id, label: `${t.ondemand.classes[classOf(v.category)]} · ${displayPlate(v.plate)}` }))} />
            <PlacePicker label={t.ondemand.waitingAt} value={area} onChange={setArea} places={places} />
            <Text style={[type.small, { color: c.textMuted, marginTop: -space.sm, marginBottom: space.md }]}>{t.ondemand.waitingHint}</Text>
            {locationOff && !area ? <Notice tone="warning">{t.ondemand.locationDenied}</Notice> : null}
            <Button label={t.ondemand.goOnline} loading={busy === "online"} disabled={!vehicle} onPress={() => void goOnline()} />
          </View>
        )
      ) : (
        <>
          {status.current_ride ? (
            <Pressable accessibilityRole="button" onPress={() => router.push({ pathname: "/ride/[id]", params: { id: status.current_ride! } })}
              style={({ pressed }) => ({ marginTop: space.lg, opacity: pressed ? 0.85 : 1 })}>
              <Card style={{ borderColor: c.brand, borderWidth: 2 }}>
                <Text style={[type.subheading, { color: c.text }]}>{t.ondemand.currentRide}</Text>
                <Text style={[type.small, { color: c.brand, marginTop: space.xs }]}>{t.ondemand.open}</Text>
              </Card>
            </Pressable>
          ) : (
            <>
              <DriverQuotes items={quoteRequests} onChanged={load} />
              <SectionTitle>{t.ondemand.requests}</SectionTitle>
              {requests.length === 0 ? (
                <EmptyState icon="radio-outline" title={t.ondemand.onlineHint(0)} hint={t.ondemand.noRequests} />
              ) : (
                requests.map((r) => (
                  <Card key={r.ride_id} style={{ marginBottom: space.md }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
                      <VehicleArt kind={CLASS_ART[r.vehicle_class]} width={48} />
                      <Text style={[type.subheading, { color: c.text, flex: 1 }]}>{formatMoney(r.fare_minor, r.currency)}</Text>
                      <Text style={[type.small, { color: c.success, fontWeight: "600" }]}>{t.ondemand.pickupAway(formatDistance(r.pickup_distance_m))}</Text>
                    </View>
                    <Text style={[type.body, { color: c.text, marginTop: space.sm }]}>{`${r.pickup_name} → ${r.dropoff_name}`}</Text>
                    {r.pickup_note ? <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>{t.ondemand.note(r.pickup_note)}</Text> : null}
                    <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>
                      {`${t.ondemand.trip(formatDistance(r.distance_m), minutes(r.duration_s))} · ${r.passenger_name}${r.passenger_rating ? ` ${t.ondemand.passengerRating(r.passenger_rating)}` : ""}`}
                    </Text>
                    {Number(r.fee_minor) > 0 ? (
                      <Text style={[type.small, { color: r.passenger_fee_ready ? c.textMuted : c.warning, marginTop: space.xs }]}>
                        {r.passenger_fee_ready
                          ? t.wallet.feeOnAccept(formatMoney(Number(r.fee_minor), r.currency))
                          : `${t.wallet.feeOnAccept(formatMoney(Number(r.fee_minor), r.currency))} · ${t.wallet.passengerShort}`}
                      </Text>
                    ) : null}
                    {feeIssue?.ride === r.ride_id ? (
                      <View style={{ marginTop: space.md }}>
                        <Notice tone="warning">
                          {feeIssue.problem === "own_short"
                            ? t.wallet.ownShort(formatMoney(Number(r.fee_minor), r.currency))
                            : t.wallet.otherShort(formatMoney(Number(r.fee_minor), r.currency))}
                        </Notice>
                      </View>
                    ) : null}
                    <View style={{ marginTop: space.md, gap: space.sm }}>
                      {feeIssue?.ride === r.ride_id && feeIssue.problem === "own_short" ? (
                        <Button label={t.wallet.openWallet} onPress={() => router.push("/wallet")} />
                      ) : feeIssue?.ride === r.ride_id && feeIssue.problem === "other_short" ? (
                        <Button label={t.wallet.payBoth(formatMoney(2 * Number(r.fee_minor), r.currency))} loading={busy === r.ride_id}
                          disabled={!!busy} onPress={() => void accept(r.ride_id, true)} />
                      ) : (
                        <Button label={t.ondemand.accept} loading={busy === r.ride_id} disabled={!!busy} onPress={() => void accept(r.ride_id)} />
                      )}
                    </View>
                  </Card>
                ))
              )}
            </>
          )}
          <View style={{ gap: space.sm, marginTop: space.md }}>
            <Button variant="secondary" label={t.ondemand.updateLocation} loading={busy === "location"} onPress={() => void updateLocation()} />
            <Button variant="quiet" label={t.ondemand.goOffline} loading={busy === "offline"} disabled={!!status.current_ride}
              onPress={() => void act("offline", () => supabase!.rpc("go_offline"))} />
          </View>
          <BackgroundCard />
        </>
      )}
    </Screen>
  );
}

// Whether requests reach the rider while they use other apps: on in the installed app once they allow
// location "all the time"; in Expo Go they keep Sojona open.
function BackgroundCard() {
  const c = useColors();
  const { t } = useI18n();
  const { inBackground, enableBackground } = usePresence();
  const [available, setAvailable] = useState<boolean | null>(null);
  const [permission, setPermission] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    void (async () => {
      setAvailable(await backgroundAvailable());
      setPermission(await backgroundPermission());
    })();
  }, [inBackground]);
  if (available === null) return null;

  const box = { marginTop: space.lg, padding: space.md, borderRadius: radius.md, backgroundColor: inBackground ? c.successSoft : c.surface };
  if (!available) return <View style={box}><Text style={[type.small, { color: c.textMuted }]}>{t.presence.bgNeedsApp}</Text></View>;
  if (inBackground) return <View style={box}><Text style={[type.small, { color: c.success, fontWeight: "600" }]}>{t.presence.bgOn}</Text></View>;
  return (
    <View style={box}>
      <Text style={[type.subheading, { color: c.text }]}>{t.presence.bgTitle}</Text>
      <Text style={[type.small, { color: c.textSoft, marginTop: space.xs, marginBottom: space.md }]}>
        {permission === "denied" ? t.presence.bgDenied : t.presence.bgBody}
      </Text>
      <Button label={t.presence.bgButton} loading={asking}
        onPress={async () => {
          // Once refused, Android only lets the person change it in Settings.
          if (permission === "denied") return void Linking.openSettings();
          setAsking(true);
          await enableBackground();
          setPermission(await backgroundPermission());
          setAsking(false);
        }} />
    </View>
  );
}
