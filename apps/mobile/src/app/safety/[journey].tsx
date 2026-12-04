import { useCallback, useRef, useState } from "react";
import { Linking, Platform, Share, Text, View } from "react-native";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { Button, Card, Loading, Notice, Screen, SectionTitle } from "../../components/ui";
import { useAuth } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import { supabase } from "../../lib/supabase";
import { displayPlate, formatKenyaDateTime } from "../../lib/rides";
import { EMERGENCY_NUMBERS, sharedTripLink, smsUrl, tripText } from "../../lib/safety";
import { currentPosition } from "../../lib/location";
import { ACTIVE_RIDE, type RideStatus } from "../../lib/ondemand";
import { space, type, useColors } from "../../theme/tokens";

type Details = {
  journey_id: string; status: string; origin_name: string; destination_name: string; departs_at: string;
  driver_name: string; vehicle: string; plate: string | null;
};
type Contact = { id: string; name: string; phone: string };
type RideDetails = {
  ride_id: string; status: RideStatus; pickup_name: string; dropoff_name: string; requested_at: string;
  driver_name: string | null; vehicle: string | null; plate: string | null;
};

// A ride shown in the journey's shape, so the SOS text and the share message read the same for both.
const rideAsTrip = (r: RideDetails, waiting: string): Details => ({
  journey_id: r.ride_id,
  status: r.status === "in_progress" ? "in_progress" : ACTIVE_RIDE.includes(r.status) ? "scheduled" : r.status === "completed" ? "completed" : "cancelled",
  origin_name: r.pickup_name, destination_name: r.dropoff_name, departs_at: r.requested_at,
  driver_name: r.driver_name ?? waiting, vehicle: r.vehicle ?? "", plate: r.plate,
});

// SOS and trip sharing for one journey, for the driver or a passenger on it, or (with ride=1) for an
// on-demand ride. A ride's SOS also sends the phone's position when the person allows it.
// Every SOS action tells the TransitX safety team; calls and texts go from the person's own phone,
// so they work even if TransitX can't be reached.
export default function Safety() {
  const c = useColors();
  const { t, language } = useI18n();
  const { session } = useAuth();
  const { journey, ride } = useLocalSearchParams<{ journey: string; ride?: string }>();
  const isRide = ride === "1";
  const [trip, setTrip] = useState<Details | null>(null);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [failed, setFailed] = useState(false);
  const [alert, setAlert] = useState<"sent" | "failed" | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [shared, setShared] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const raised = useRef<Promise<void> | null>(null);

  const load = useCallback(async () => {
    if (!supabase || !session || !journey) return;
    setFailed(false);
    const [d, k] = await Promise.all([
      isRide ? supabase.rpc("ride_details", { p_ride: journey }) : supabase.rpc("journey_details", { p_journey: journey }),
      supabase.from("emergency_contacts").select("id, name, phone").order("created_at"),
    ]);
    const row = (d.data as (Details | RideDetails)[] | null)?.[0];
    const details = row && isRide ? rideAsTrip(row as RideDetails, t.ondemand.statuses.searching) : (row as Details | undefined);
    if (d.error || !details) return setFailed(true);
    setTrip(details);
    setContacts((k.data as Contact[] | null) ?? []);
  }, [session, journey, isRide, t]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  // Raised once per visit to this screen; the server folds repeat presses into one alert anyway.
  const raiseAlert = () => {
    raised.current ??= (async () => {
      let error: unknown;
      if (isRide) {
        const here = await currentPosition();
        ({ error } = await supabase!.rpc("raise_ride_sos", { p_ride: journey, p_lat: here?.lat ?? null, p_lng: here?.lng ?? null }));
      } else {
        ({ error } = await supabase!.rpc("raise_sos", { p_journey: journey }));
      }
      setAlert(error ? "failed" : "sent");
      if (error) raised.current = null;
    })();
    return raised.current;
  };

  const ensureLink = async () => {
    if (isRide) return null; // Rides are shared as text; live links cover shared journeys for now.
    const { data, error } = await supabase!.rpc("share_trip", { p_journey: journey });
    const token = (data as { token: string }[] | null)?.[0]?.token;
    if (error || !token) return null;
    const url = sharedTripLink(token);
    setLink(url);
    setShared(true);
    return url;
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
  if (!trip) return <Loading />;

  const when = formatKenyaDateTime(trip.departs_at, language);
  const live = trip.status === "scheduled" || trip.status === "in_progress";

  const call = (num: string) => {
    void Linking.openURL(`tel:${num}`);
    void raiseAlert();
  };

  const textContacts = async () => {
    void raiseAlert();
    const url = live ? await ensureLink() : null;
    const body = t.safety.sosText(tripText(trip, when, url, displayPlate));
    void Linking.openURL(smsUrl(contacts.map((k) => k.phone), body, Platform.OS));
  };

  const share = async () => {
    setBusy(true);
    setNotice(null);
    const url = await ensureLink();
    setBusy(false);
    if (!url && !isRide) setNotice(t.safety.noLinkYet);
    await Share.share({ message: t.safety.shareText(tripText(trip, when, url, displayPlate)) }).catch(() => undefined);
  };

  const stopSharing = async () => {
    setBusy(true);
    const { error } = await supabase!.rpc("stop_sharing_trip", { p_journey: journey });
    setBusy(false);
    if (error) return setNotice(error.message || t.common.error);
    setShared(false);
    setLink(null);
    setNotice(t.safety.stopped);
  };

  return (
    <Screen>
      <Card style={{ borderColor: c.danger, backgroundColor: c.dangerSoft }}>
        <Text accessibilityRole="header" style={[type.heading, { color: c.danger }]}>{t.safety.sos}</Text>
        <Text style={[type.body, { color: c.text, marginTop: space.xs, marginBottom: space.lg }]}>{t.safety.sosIntro}</Text>
        <View style={{ gap: space.sm }}>
          <Button variant="danger" label={t.safety.call999} onPress={() => call(EMERGENCY_NUMBERS[0])} />
          <Button variant="danger" label={t.safety.call112} onPress={() => call(EMERGENCY_NUMBERS[1])} />
          {contacts.length ? (
            <Button variant="secondary" label={t.safety.textContacts} onPress={() => void textContacts()} />
          ) : (
            <>
              <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>{t.safety.noContacts}</Text>
              <Button variant="quiet" label={t.safety.addContacts} onPress={() => router.push("/safety/contacts")} />
            </>
          )}
        </View>
        {alert ? (
          <View style={{ marginTop: space.md }}>
            <Notice tone={alert === "sent" ? "info" : "warning"}>{alert === "sent" ? t.safety.alerted : t.safety.alertFailed}</Notice>
          </View>
        ) : null}
      </Card>

      {live ? (
        <>
          <SectionTitle>{t.safety.shareTitle}</SectionTitle>
          <Text style={[type.small, { color: c.textSoft, marginBottom: space.md }]}>{t.safety.shareIntro}</Text>
          {notice ? <Notice>{notice}</Notice> : null}
          {link ? <Text selectable style={[type.small, { color: c.brand, marginBottom: space.md }]}>{link}</Text> : null}
          <View style={{ gap: space.sm }}>
            <Button label={t.safety.share} loading={busy} onPress={() => void share()} />
            {shared ? <Button variant="quiet" label={t.safety.stopSharing} disabled={busy} onPress={() => void stopSharing()} /> : null}
          </View>
        </>
      ) : null}
    </Screen>
  );
}
