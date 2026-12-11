import { useCallback, useState } from "react";
import { Alert, Linking, Platform, Switch, Text, View } from "react-native";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { Button, Card, ChipGroup, Field, Loading, Notice, Screen, SectionTitle, TrustBadgeChip } from "../../../components/ui";
import { NumberStepper } from "../../../components/NumberStepper";
import { useAuth, type TrustBadge } from "../../../auth/AuthProvider";
import { useI18n } from "../../../i18n";
import type { Strings } from "../../../i18n/en";
import { supabase } from "../../../lib/supabase";
import { usePlaces } from "../../../lib/places";
import { displayKenyanPhone } from "../../../lib/phone";
import { displayPlate, formatKenyaDateTime, formatMoney, newRequestKey, placeFromParam } from "../../../lib/rides";
import { feeProblem, useWallet, type FeeProblem } from "../../../lib/wallet";
import { priceToMinor } from "../../../lib/quotes";
import { openTripDirections } from "../../../lib/navigation";
import { space, type, useColors } from "../../../theme/tokens";

type BookingStatus = keyof Strings["travel"]["statuses"];
type Details = {
  journey_id: string; driver_id: string; status: "scheduled" | "in_progress" | "completed" | "cancelled"; driver_name: string; driver_badge: TrustBadge;
  driver_phone: string | null; vehicle: string; plate: string | null; origin_name: string; destination_name: string;
  departs_at: string; arrives_at: string; seats_left: number; price_per_seat_minor: number; currency: string;
  notes: string | null; confidence: string; my_booking_id: string | null; my_booking_status: BookingStatus | null;
};
type Rating = { average: string | null; ratings: number };
type Booking = {
  id: string; seats: number; pickup_name: string; dropoff_name: string; pickup_eta: string; dropoff_eta: string; total_minor: number;
  currency: string; passenger_pays_both: boolean; offer_by: "driver" | "passenger" | null; price_per_seat_minor: number;
};

// One ride, seen by a passenger: details, the seat request, then its status.
export default function Ride() {
  const c = useColors();
  const { t, language } = useI18n();
  const { session } = useAuth();
  const params = useLocalSearchParams<{ id: string; from?: string; to?: string; seats?: string; eta?: string }>();
  const { places } = usePlaces();
  const [ride, setRide] = useState<Details | null>(null);
  const [booking, setBooking] = useState<Booking | null>(null);
  const [rating, setRating] = useState<Rating | null>(null);
  const [failed, setFailed] = useState(false);
  const [seats, setSeats] = useState(Number(params.seats) || 1);
  const [message, setMessage] = useState("");
  // One key per request attempt on this screen: a retry after a dropped connection cannot book twice.
  const [requestKey, setRequestKey] = useState(newRequestKey);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const { wallet } = useWallet(session?.user.id ?? null);
  const fee = wallet?.fees_enabled ? wallet.fees.ride_share ?? 0 : 0;
  const [seatPrice, setSeatPrice] = useState("");
  const [range, setRange] = useState<{ min_minor: number; max_minor: number } | null>(null);
  const [feeIssue, setFeeIssue] = useState<FeeProblem>(null);

  const load = useCallback(async () => {
    if (!supabase || !session || !params.id) return;
    setFailed(false);
    const d = await supabase.rpc("journey_details", { p_journey: params.id });
    const details = (d.data as Details[] | null)?.[0];
    if (d.error || !details) return setFailed(true);
    setRide(details);
    void supabase.rpc("user_rating", { p_user: details.driver_id })
      .then(({ data }) => setRating((data as Rating[] | null)?.[0] ?? null));
    if (details.my_booking_id) {
      const b = await supabase.from("bookings")
        .select("id, seats, pickup_name, dropoff_name, pickup_eta, dropoff_eta, total_minor, currency, passenger_pays_both, offer_by, price_per_seat_minor")
        .eq("id", details.my_booking_id).maybeSingle();
      setBooking((b.data as Booking | null) ?? null);
      const rg = await supabase.rpc("seat_price_range", { p_booking: details.my_booking_id });
      const first = (rg.data as { min_minor: number; max_minor: number }[] | null)?.[0];
      setRange(first ? { min_minor: Number(first.min_minor), max_minor: Number(first.max_minor) } : null);
    } else setBooking(null);
  }, [session, params.id]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  if (!session) return <Screen><Notice>{t.common.signInRequired}</Notice></Screen>;
  if (failed) {
    return (
      <Screen>
        <Notice tone="danger">{t.common.error}</Notice>
        <Button label={t.common.retry} onPress={() => void load()} />
      </Screen>
    );
  }
  if (!ride || !places) return <Loading />;

  const from = placeFromParam(params.from, places);
  const to = placeFromParam(params.to, places);
  const live = ride.my_booking_status === "requested" || ride.my_booking_status === "confirmed";
  const chosen = Math.min(seats, Math.max(1, ride.seats_left));
  const canRequest = !live && ride.status === "scheduled" && from && to && ride.seats_left > 0;

  const request = async () => {
    if (!from || !to) return;
    setBusy(true);
    setFailure(null);
    const { error } = await supabase!.rpc("request_seats", {
      p_journey: ride.journey_id, p_seats: chosen,
      p_pickup_name: from.name, p_pickup_lat: from.lat, p_pickup_lng: from.lng,
      p_dropoff_name: to.name, p_dropoff_lat: to.lat, p_dropoff_lng: to.lng,
      p_idempotency_key: requestKey, p_message: message.trim() || null,
    });
    setBusy(false);
    if (error) return setFailure(error.message || t.common.error);
    setSent(true);
    await load();
  };

  const offerSeatPrice = async () => {
    if (!booking) return;
    const minor = priceToMinor(seatPrice);
    if (minor == null) return setFailure(t.quotes.badPrice);
    setBusy(true);
    setFailure(null);
    const { error } = await supabase!.rpc("offer_seat_price", { p_booking: booking.id, p_price_minor: minor });
    setBusy(false);
    if (error) return setFailure(error.message || t.common.error);
    setSeatPrice("");
    await load();
  };

  const acceptSeatPrice = async (payBoth = false) => {
    if (!booking) return;
    setBusy(true);
    setFailure(null);
    setFeeIssue(null);
    const { error } = await supabase!.rpc("accept_seat_price", { p_booking: booking.id, p_pay_both: payBoth });
    setBusy(false);
    const problem = feeProblem(error);
    if (problem) setFeeIssue(problem);
    else if (error) setFailure(error.message || t.common.error);
    await load();
  };

  const setPayBoth = async (on: boolean) => {
    if (!booking) return;
    setBooking({ ...booking, passenger_pays_both: on });
    const { error } = await supabase!.rpc("set_booking_pay_both", { p_booking: booking.id, p_on: on });
    if (error) {
      setFailure(error.message || t.common.error);
      await load();
    }
  };

  const cancel = () => {
    const run = async () => {
      if (!booking) return;
      setBusy(true);
      const { error } = await supabase!.rpc("cancel_booking", { p_booking: booking.id });
      setBusy(false);
      if (error) return setFailure(error.message || t.common.error);
      setSent(false);
      setRequestKey(newRequestKey());  // a later request on this ride is a new one
      await load();
    };
    if (Platform.OS === "web") {
      if (globalThis.confirm?.(`${t.travel.cancelConfirmTitle}\n${t.travel.cancelConfirmBody}`)) void run();
      return;
    }
    Alert.alert(t.travel.cancelConfirmTitle, t.travel.cancelConfirmBody, [
      { text: t.travel.keep, style: "cancel" },
      { text: t.travel.cancelRequest, style: "destructive", onPress: () => void run() },
    ]);
  };

  return (
    <Screen>
      {sent ? <Notice>{t.travel.requested}</Notice> : null}

      <Card>
        <Text style={[type.caption, { color: c.textMuted }]}>{t.travel.route}</Text>
        <Text accessibilityRole="header" style={[type.heading, { color: c.text, marginTop: space.xs }]}>{`${ride.origin_name} → ${ride.destination_name}`}</Text>
        <Text style={[type.body, { color: c.textSoft, marginTop: space.xs }]}>{formatKenyaDateTime(ride.departs_at, language)}</Text>
        <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>
          {`${t.travel.perSeat(formatMoney(ride.price_per_seat_minor, ride.currency))} · ${t.travel.seatsLeft(ride.seats_left)}`}
        </Text>
      </Card>

      <Card style={{ marginTop: space.md }}>
        <Text style={[type.caption, { color: c.textMuted }]}>{t.travel.driver}</Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm, marginTop: space.xs, flexWrap: "wrap" }}>
          <Text style={[type.subheading, { color: c.text }]}>{ride.driver_name}</Text>
          <TrustBadgeChip badge={ride.driver_badge} />
          {rating ? (
            <Text style={[type.small, { color: c.textSoft }]}>
              {rating.average ? t.safety.rating(rating.average, rating.ratings) : t.safety.newMember}
            </Text>
          ) : null}
        </View>
        <Text style={[type.small, { color: c.textSoft, marginTop: space.sm }]}>
          {`${ride.vehicle}${ride.plate ? ` · ${t.travel.plate} ${displayPlate(ride.plate)}` : ""}`}
        </Text>
        {ride.notes ? (
          <Text style={[type.small, { color: c.text, marginTop: space.sm }]}>{`${t.travel.notes}: ${ride.notes}`}</Text>
        ) : null}
        {ride.driver_phone ? (
          <View style={{ marginTop: space.md }}>
            <Button variant="secondary" label={`${t.travel.callDriver} ${displayKenyanPhone(`+${ride.driver_phone}`)}`}
              onPress={() => void Linking.openURL(`tel:+${ride.driver_phone}`)} />
          </View>
        ) : null}
      </Card>

      {booking && ride.my_booking_status ? (
        <>
          <SectionTitle>{t.travel.statusLabel}</SectionTitle>
          <Card>
            <Text style={[type.subheading, { color: ride.my_booking_status === "confirmed" ? c.success : live ? c.warning : c.textMuted }]}>
              {t.travel.statuses[ride.my_booking_status]}
            </Text>
            <Text style={[type.small, { color: c.textSoft, marginTop: space.sm }]}>
              {`${t.travel.pickup}: ${booking.pickup_name}, ${formatKenyaDateTime(booking.pickup_eta, language)}`}
            </Text>
            <Text style={[type.small, { color: c.textSoft }]}>{`${t.travel.dropoff}: ${booking.dropoff_name}`}</Text>
            <Text style={[type.small, { color: c.textSoft }]}>
              {`${t.drive.seatsCount(booking.seats)} · ${formatMoney(booking.total_minor, booking.currency)}`}
            </Text>
          </Card>
          {live ? (
            <View style={{ marginTop: space.lg }}>
              <View style={{ marginBottom: space.md, gap: space.sm }}>
                {ride.my_booking_status === "confirmed" ? (
                  <Button label={t.nav.walkToPickup(booking.pickup_name)}
                    onPress={() => void openTripDirections("booking", booking.id, "pickup").then((e) => { if (e) setFailure(e); })} />
                ) : null}
                <Button variant="secondary" label={t.chat.messageDriver} onPress={() => router.push({ pathname: "/chat/[booking]", params: { booking: booking.id } })} />
                <Button variant="secondary" label={t.safety.open} onPress={() => router.push({ pathname: "/safety/[journey]", params: { journey: ride.journey_id } })} />
              </View>
              <Notice>{t.travel.payNote(formatMoney(booking.total_minor, booking.currency))}</Notice>
              {ride.my_booking_status === "requested" ? (
                <View style={{ marginBottom: space.md, gap: space.sm }}>
                  {booking.offer_by === "driver" ? (
                    <>
                      <Notice>{t.quotes.seatOfferFromDriver(ride.driver_name, formatMoney(booking.price_per_seat_minor, booking.currency))}</Notice>
                      {feeIssue ? (
                        <Notice tone="warning">
                          {feeIssue === "own_short" ? t.wallet.ownShort(formatMoney(fee, booking.currency)) : t.quotes.driverShort(formatMoney(fee, booking.currency))}
                        </Notice>
                      ) : null}
                      {feeIssue === "own_short" ? (
                        <Button label={t.wallet.openWallet} onPress={() => router.push("/wallet")} />
                      ) : feeIssue === "other_short" ? (
                        <Button label={t.wallet.payBoth(formatMoney(2 * fee, booking.currency))} loading={busy} onPress={() => void acceptSeatPrice(true)} />
                      ) : (
                        <Button label={t.quotes.acceptSeatPrice(formatMoney(booking.price_per_seat_minor, booking.currency))} loading={busy}
                          onPress={() => void acceptSeatPrice()} />
                      )}
                    </>
                  ) : booking.offer_by === "passenger" ? (
                    <Text style={[type.small, { color: c.textSoft }]}>{t.quotes.seatOfferWaitingDriver(formatMoney(booking.price_per_seat_minor, booking.currency))}</Text>
                  ) : null}
                  {booking.offer_by !== "passenger" ? (
                    <>
                      <Field label={t.quotes.offerPerSeat} keyboardType="number-pad" value={seatPrice} onChangeText={setSeatPrice}
                        help={range ? t.quotes.seatRange(formatMoney(range.min_minor, booking.currency), formatMoney(range.max_minor, booking.currency)) : undefined} />
                      <Button variant="secondary" label={t.quotes.sendOffer} disabled={busy || !seatPrice} onPress={() => void offerSeatPrice()} />
                    </>
                  ) : null}
                </View>
              ) : null}
              {fee > 0 && ride.my_booking_status === "requested" ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: space.md, marginBottom: space.md }}>
                  <View style={{ flex: 1 }}>
                    <Text style={[type.body, { color: c.text }]}>{t.wallet.bookingPayBoth}</Text>
                    <Text style={[type.small, { color: c.textMuted }]}>{t.wallet.bookingPayBothHint(formatMoney(2 * fee, booking.currency))}</Text>
                  </View>
                  <Switch accessibilityLabel={t.wallet.bookingPayBoth} value={booking.passenger_pays_both}
                    onValueChange={(on) => void setPayBoth(on)} />
                </View>
              ) : null}
              {failure ? <Notice tone="danger">{failure}</Notice> : null}
              {ride.status === "scheduled" ? (
                <Button variant="quiet" label={t.travel.cancelRequest} loading={busy} onPress={cancel} />
              ) : null}
            </View>
          ) : null}
        </>
      ) : null}

      {canRequest ? (
        <>
          <SectionTitle>{t.travel.yourTrip}</SectionTitle>
          <Text style={[type.small, { color: c.textSoft }]}>{`${t.travel.pickup}: ${from.name}${params.eta ? `, ${formatKenyaDateTime(params.eta, language)}` : ""}`}</Text>
          <Text style={[type.small, { color: c.textSoft, marginBottom: space.lg }]}>{`${t.travel.dropoff}: ${to.name}`}</Text>
          <NumberStepper label={t.travel.seatsToRequest} value={chosen} onChange={setSeats} min={1} max={Math.max(1, ride.seats_left)}
            decreaseLabel={t.travel.fewerSeats} increaseLabel={t.travel.moreSeats} />
          <Field label={t.travel.message} placeholder={t.travel.messagePlaceholder} value={message} onChangeText={setMessage} multiline maxLength={300} />
          <Notice>{t.travel.payNote(formatMoney(ride.price_per_seat_minor * chosen, ride.currency))}</Notice>
          <Text style={[type.small, { color: c.textMuted, marginBottom: space.md }]}>{t.travel.requestNote}</Text>
          {fee > 0 ? (
            <Text style={[type.small, { color: c.textMuted, marginBottom: space.md }]}>{t.wallet.feeOnAccept(formatMoney(fee, ride.currency))}</Text>
          ) : null}
          {fee > 0 && wallet && wallet.balance_minor < fee ? (
            <View style={{ marginBottom: space.md }}>
              <Notice tone="warning">{t.wallet.lowBalance(formatMoney(fee, ride.currency))}</Notice>
              <Button variant="secondary" label={t.wallet.openWallet} onPress={() => router.push("/wallet")} />
            </View>
          ) : null}
          {failure ? <Notice tone="danger">{failure}</Notice> : null}
          <Button label={t.travel.request} loading={busy} onPress={() => void request()} />
        </>
      ) : null}
    </Screen>
  );
}
