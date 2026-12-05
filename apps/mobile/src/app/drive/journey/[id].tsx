import { useCallback, useState, type ReactNode } from "react";
import { Alert, Linking, Platform, Text, TextInput, View } from "react-native";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { Button, Card, Loading, Notice, Screen, SectionTitle } from "../../../components/ui";
import { useAuth } from "../../../auth/AuthProvider";
import { useI18n } from "../../../i18n";
import type { Strings } from "../../../i18n/en";
import { supabase } from "../../../lib/supabase";
import { displayPlate, formatKenyaDateTime, formatMoney } from "../../../lib/rides";
import { displayKenyanPhone } from "../../../lib/phone";
import { feeProblem, useWallet, type FeeProblem } from "../../../lib/wallet";
import { priceToMinor } from "../../../lib/quotes";
import { openDirections, openTripDirections } from "../../../lib/navigation";
import { radius, space, type, useColors } from "../../../theme/tokens";

type JourneyStatus = keyof Strings["drive"]["statuses"];
type BookingStatus = keyof Strings["drive"]["bookingStatuses"];
type Details = {
  journey_id: string; status: JourneyStatus; driver_id: string; vehicle: string; plate: string | null;
  origin_name: string; destination_name: string; departs_at: string; arrives_at: string; distance_m: number;
  seats_total: number; seats_left: number; price_per_seat_minor: number; currency: string; notes: string | null; confidence: string;
};
type Passenger = {
  booking_id: string; status: BookingStatus; passenger_name: string; passenger_phone: string | null; seats: number;
  pickup_name: string; pickup_lat: number; pickup_lng: number; pickup_eta: string; dropoff_name: string; dropoff_eta: string; message: string | null;
  total_minor: number; currency: string; respond_by: string;
};

// The driver's view of one journey: requests to answer, confirmed passengers, and cancelling.
export default function DriverJourney() {
  const c = useColors();
  const { t, language } = useI18n();
  const { session } = useAuth();
  const { id, published } = useLocalSearchParams<{ id: string; published?: string }>();
  const [journey, setJourney] = useState<Details | null>(null);
  const [passengers, setPassengers] = useState<Passenger[]>([]);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [feeIssue, setFeeIssue] = useState<{ booking: string; problem: Exclude<FeeProblem, null> } | null>(null);
  const { wallet } = useWallet(session?.user.id ?? null);
  const fee = wallet?.fees.ride_share ?? 0;
  const [offers, setOffers] = useState<Record<string, { offer_by: "driver" | "passenger" | null; price_per_seat_minor: number }>>({});
  const [counters, setCounters] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    if (!supabase || !session || !id) return;
    setFailed(false);
    const [d, p] = await Promise.all([
      supabase.rpc("journey_details", { p_journey: id }),
      supabase.rpc("journey_passengers", { p_journey: id }),
    ]);
    const details = (d.data as Details[] | null)?.[0];
    if (d.error || p.error || !details) return setFailed(true);
    setJourney(details);
    setPassengers(p.data as Passenger[]);
    const o = await supabase.from("bookings").select("id, offer_by, price_per_seat_minor").eq("journey_id", id).eq("status", "requested");
    setOffers(Object.fromEntries(((o.data ?? []) as { id: string; offer_by: "driver" | "passenger" | null; price_per_seat_minor: number }[])
      .map((b) => [b.id, { offer_by: b.offer_by, price_per_seat_minor: Number(b.price_per_seat_minor) }])));
  }, [session, id]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const answer = async (bookingId: string, accept: boolean, payBoth = false) => {
    setBusy(bookingId);
    setFailure(null);
    setFeeIssue(null);
    const { error } = await supabase!.rpc("respond_to_booking", { p_booking: bookingId, p_accept: accept, p_pay_both: payBoth });
    setBusy(null);
    const problem = feeProblem(error);
    if (problem) setFeeIssue({ booking: bookingId, problem });
    else if (error) setFailure(error.message || t.common.error);
    await load();
  };

  const counterPrice = async (bookingId: string) => {
    const minor = priceToMinor(counters[bookingId] ?? "");
    if (minor == null) return setFailure(t.quotes.badPrice);
    setBusy(bookingId);
    setFailure(null);
    const { error } = await supabase!.rpc("offer_seat_price", { p_booking: bookingId, p_price_minor: minor });
    setBusy(null);
    if (error) setFailure(error.message || t.common.error);
    else setCounters((all) => ({ ...all, [bookingId]: "" }));
    await load();
  };

  const runJourney = async (fn: "start_journey" | "complete_journey") => {
    setBusy(fn);
    setFailure(null);
    const { error } = await supabase!.rpc(fn, { p_journey: id });
    setBusy(null);
    if (error) setFailure(error.message || t.common.error);
    await load();
  };

  const endJourney = () => {
    if (Platform.OS === "web") {
      // eslint-disable-next-line no-alert
      if (globalThis.confirm?.(`${t.safety.endConfirmTitle}\n${t.safety.endConfirmBody}`)) void runJourney("complete_journey");
      return;
    }
    Alert.alert(t.safety.endConfirmTitle, t.safety.endConfirmBody, [
      { text: t.safety.keepGoing, style: "cancel" },
      { text: t.safety.endJourney, onPress: () => void runJourney("complete_journey") },
    ]);
  };

  const cancelJourney = () => {
    const run = async () => {
      setBusy("journey");
      const { error } = await supabase!.rpc("cancel_journey", { p_journey: id });
      setBusy(null);
      if (error) return setFailure(error.message || t.common.error);
      await load();
    };
    if (Platform.OS === "web") {
      // eslint-disable-next-line no-alert
      if (globalThis.confirm?.(`${t.drive.cancelConfirmTitle}\n${t.drive.cancelConfirmBody}`)) void run();
      return;
    }
    Alert.alert(t.drive.cancelConfirmTitle, t.drive.cancelConfirmBody, [
      { text: t.drive.keepJourney, style: "cancel" },
      { text: t.drive.cancelJourney, style: "destructive", onPress: () => void run() },
    ]);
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
  if (!journey) return <Loading />;

  const waiting = passengers.filter((p) => p.status === "requested");
  const confirmed = passengers.filter((p) => p.status === "confirmed");
  const earlier = passengers.filter((p) => p.status !== "requested" && p.status !== "confirmed");
  const booked = journey.seats_total - journey.seats_left - waiting.reduce((n, p) => n + p.seats, 0);

  return (
    <Screen>
      {published ? <Notice>{t.drive.published}</Notice> : null}
      {journey.status === "cancelled" ? <Notice tone="warning">{t.drive.cancelledNotice}</Notice> : null}

      <Card>
        <Text accessibilityRole="header" style={[type.heading, { color: c.text }]}>{`${journey.origin_name} → ${journey.destination_name}`}</Text>
        <Text style={[type.body, { color: c.textSoft, marginTop: space.xs }]}>{formatKenyaDateTime(journey.departs_at, language)}</Text>
        <Text style={[type.small, { color: c.textMuted, marginTop: space.sm }]}>
          {`${journey.vehicle}${journey.plate ? ` · ${displayPlate(journey.plate)}` : ""}`}
        </Text>
        <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>
          {`${t.drive.seatsSummary(booked, journey.seats_total)} · ${t.drive.perSeat(formatMoney(journey.price_per_seat_minor, journey.currency))}`}
        </Text>
        <Text style={[type.caption, { color: c.textMuted, marginTop: space.sm }]}>{t.drive.statuses[journey.status]}</Text>
      </Card>
      {journey.confidence === "estimated" ? (
        <Text style={[type.small, { color: c.textMuted, marginTop: space.sm }]}>{t.drive.estimatedRoute}</Text>
      ) : null}
      {failure ? <View style={{ marginTop: space.md }}><Notice tone="danger">{failure}</Notice></View> : null}

      {journey.status === "scheduled" && Date.parse(journey.departs_at) - Date.now() <= 3_600_000 ? (
        <View style={{ marginTop: space.lg }}>
          <Text style={[type.small, { color: c.textMuted, marginBottom: space.sm }]}>{t.safety.startHint}</Text>
          <Button label={t.safety.startJourney} loading={busy === "start_journey"} disabled={busy !== null}
            onPress={() => void runJourney("start_journey")} />
        </View>
      ) : null}
      {journey.status === "in_progress" ? (
        <View style={{ marginTop: space.lg }}>
          <Button label={t.safety.endJourney} loading={busy === "complete_journey"} disabled={busy !== null} onPress={endJourney} />
        </View>
      ) : null}
      {journey.status === "scheduled" || journey.status === "in_progress" ? (
        <View style={{ marginTop: space.sm }}>
          <Button variant="secondary" label={t.safety.open}
            onPress={() => router.push({ pathname: "/safety/[journey]", params: { journey: journey.journey_id } })} />
        </View>
      ) : null}

      {journey.status === "scheduled" || waiting.length ? <SectionTitle>{t.drive.requests}</SectionTitle> : null}
      {journey.status !== "scheduled" && waiting.length === 0 ? null : waiting.length === 0 ? (
        <Text style={[type.small, { color: c.textMuted }]}>{t.drive.noRequests}</Text>
      ) : (
        waiting.map((p) => (
          <PassengerCard key={p.booking_id} p={p}>
            <Text style={[type.caption, { color: c.warning, marginBottom: space.sm }]}>
              {t.drive.respondBy(formatKenyaDateTime(p.respond_by, language))}
            </Text>
            <View style={{ marginBottom: space.sm }}>
              <Button variant="quiet" label={t.chat.message} onPress={() => router.push({ pathname: "/chat/[booking]", params: { booking: p.booking_id } })} />
            </View>
            {offers[p.booking_id]?.offer_by ? (
              <View style={{ marginBottom: space.sm, padding: space.sm, borderRadius: radius.md, backgroundColor: c.surface }}>
                <Text style={[type.small, { color: c.textSoft }]}>
                  {offers[p.booking_id].offer_by === "passenger"
                    ? t.quotes.seatOfferFromPassenger(p.passenger_name, formatMoney(offers[p.booking_id].price_per_seat_minor, p.currency))
                    : t.quotes.seatOfferWaiting(formatMoney(offers[p.booking_id].price_per_seat_minor, p.currency))}
                </Text>
              </View>
            ) : null}
            {offers[p.booking_id]?.offer_by !== "driver" ? (
              <View style={{ flexDirection: "row", gap: space.sm, marginBottom: space.sm, alignItems: "center" }}>
                <TextInput accessibilityLabel={t.quotes.counterPerSeat} keyboardType="number-pad" placeholder={t.quotes.counterPerSeat}
                  placeholderTextColor={c.textMuted} value={counters[p.booking_id] ?? ""}
                  onChangeText={(v) => setCounters((all) => ({ ...all, [p.booking_id]: v }))}
                  style={[type.body, { flex: 1, color: c.text, borderWidth: 1, borderColor: c.border, borderRadius: radius.md, padding: space.md, backgroundColor: c.surface }]} />
                <Button variant="secondary" label={t.quotes.sendOffer} disabled={busy !== null || !counters[p.booking_id]}
                  onPress={() => void counterPrice(p.booking_id)} />
              </View>
            ) : null}
            {wallet?.fees_enabled && fee > 0 ? (
              <Text style={[type.small, { color: c.textMuted, marginBottom: space.sm }]}>{t.wallet.feeOnAccept(formatMoney(fee, p.currency))}</Text>
            ) : null}
            {feeIssue?.booking === p.booking_id ? (
              <View style={{ marginBottom: space.sm, gap: space.sm }}>
                <Notice tone="warning">
                  {feeIssue.problem === "own_short" ? t.wallet.ownShort(formatMoney(fee, p.currency)) : t.wallet.otherShort(formatMoney(fee, p.currency))}
                </Notice>
                {feeIssue.problem === "own_short" ? (
                  <Button variant="secondary" label={t.wallet.openWallet} onPress={() => router.push("/wallet")} />
                ) : (
                  <Button label={t.wallet.payBoth(formatMoney(2 * fee, p.currency))} loading={busy === p.booking_id}
                    disabled={busy !== null} onPress={() => void answer(p.booking_id, true, true)} />
                )}
              </View>
            ) : null}
            <View style={{ flexDirection: "row", gap: space.sm }}>
              <View style={{ flex: 1 }}>
                <Button label={t.drive.accept} loading={busy === p.booking_id} disabled={busy !== null || offers[p.booking_id]?.offer_by === "driver"}
                  onPress={() => void answer(p.booking_id, true)} />
              </View>
              <View style={{ flex: 1 }}>
                <Button variant="secondary" label={t.drive.decline} disabled={busy !== null} onPress={() => void answer(p.booking_id, false)} />
              </View>
            </View>
          </PassengerCard>
        ))
      )}

      {confirmed.length ? (
        <>
          <SectionTitle>{t.drive.passengers}</SectionTitle>
          {confirmed.map((p) => (
            <PassengerCard key={p.booking_id} p={p}>
              <View style={{ gap: space.sm }}>
                <Button label={t.nav.toPickup(p.pickup_name)} onPress={() => openDirections(p.pickup_lat, p.pickup_lng)} />
                <Button variant="quiet" label={t.nav.toDropoff(p.dropoff_name)}
                  onPress={() => void openTripDirections("booking", p.booking_id, "dropoff").then((e) => { if (e) setFailure(e); })} />
                <Button variant="secondary" label={t.chat.message} onPress={() => router.push({ pathname: "/chat/[booking]", params: { booking: p.booking_id } })} />
                {p.passenger_phone ? (
                  <Button variant="quiet" label={`${t.drive.call} ${displayKenyanPhone(`+${p.passenger_phone}`)}`} onPress={() => void Linking.openURL(`tel:+${p.passenger_phone}`)} />
                ) : null}
              </View>
            </PassengerCard>
          ))}
        </>
      ) : null}

      {earlier.length ? (
        <>
          <SectionTitle>{t.drive.past}</SectionTitle>
          {earlier.map((p) => <PassengerCard key={p.booking_id} p={p} muted />)}
        </>
      ) : null}

      {journey.status === "scheduled" ? (
        <View style={{ marginTop: space.xl }}>
          <Notice>{t.drive.payNote}</Notice>
          <Button variant="quiet" label={t.drive.cancelJourney} loading={busy === "journey"} onPress={cancelJourney} />
        </View>
      ) : (
        <View style={{ marginTop: space.xl }}>
          <Button variant="secondary" label={t.tabs.home} onPress={() => router.replace("/")} />
        </View>
      )}
    </Screen>
  );
}

function PassengerCard({ p, muted = false, children }: { p: Passenger; muted?: boolean; children?: ReactNode }) {
  const c = useColors();
  const { t, language } = useI18n();
  return (
    <Card style={{ marginBottom: space.md, opacity: muted ? 0.65 : 1 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", gap: space.sm }}>
        <Text style={[type.subheading, { color: c.text, flex: 1 }]}>{p.passenger_name}</Text>
        <Text style={[type.caption, { color: c.textMuted }]}>{t.drive.bookingStatuses[p.status]}</Text>
      </View>
      <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>
        {`${t.drive.seatsCount(p.seats)} · ${formatMoney(p.total_minor, p.currency)}`}
      </Text>
      <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>
        {`${t.drive.pickup}: ${p.pickup_name}, ${formatKenyaDateTime(p.pickup_eta, language)}`}
      </Text>
      <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>{`${t.drive.dropoff}: ${p.dropoff_name}`}</Text>
      {p.message ? <Text style={[type.small, { color: c.text, marginTop: space.sm, fontStyle: "italic" }]}>{`“${p.message}”`}</Text> : null}
      {children ? <View style={{ marginTop: space.md }}>{children}</View> : null}
    </Card>
  );
}
