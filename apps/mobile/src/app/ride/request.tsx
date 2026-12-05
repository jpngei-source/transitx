import { useCallback, useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { Button, Field, Loading, Notice, Screen, SectionTitle, Segmented } from "../../components/ui";
import { PlacePicker } from "../../components/PlacePicker";
import { useAuth } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import type { VehicleClass } from "../../i18n/en";
import { supabase } from "../../lib/supabase";
import { usePlaces } from "../../lib/places";
import { currentPosition } from "../../lib/location";
import { formatDistance, formatMoney, newRequestKey, placeFromParam, placeParam, type Place } from "../../lib/rides";
import { minutes, type Quote } from "../../lib/ondemand";
import { useWallet } from "../../lib/wallet";
import { CLASS_ART, VehicleArt } from "../../components/VehicleArt";
import { radius, space, type, useColors } from "../../theme/tokens";
import { isRestricted } from "../../lib/fees";
import { LiveMap } from "../../components/LiveMap";
import { OtherWays } from "../../components/OtherWays";
import { useDriversNear } from "../../lib/useDriversNear";

// Request a taxi, boda boda or tuk-tuk now: where from, where to, then a fixed fare for each type.
export default function RequestRide() {
  const c = useColors();
  const { t } = useI18n();
  const { session } = useAuth();
  const { wallet } = useWallet(session?.user.id ?? null);
  const params = useLocalSearchParams<{ from?: string; to?: string; class?: VehicleClass }>();
  const { places } = usePlaces();
  const [from, setFrom] = useState<Place | null>(null);
  const [to, setTo] = useState<Place | null>(null);
  const [note, setNote] = useState("");
  const [locating, setLocating] = useState(false);
  const [locationOff, setLocationOff] = useState(false);
  const [quotes, setQuotes] = useState<Quote[] | null>(null);
  const [choice, setChoice] = useState<VehicleClass | null>(params.class ?? null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [requestKey] = useState(newRequestKey);
  const [pickerKey, setPickerKey] = useState(0);
  const [how, setHow] = useState<"quick" | "quotes">("quick");
  const drivers = useDriversNear(from, choice);

  // Start from the search the person already made, if they came from ride sharing.
  useEffect(() => {
    if (!places) return;
    if (params.from && !from) setFrom(placeFromParam(params.from, places));
    if (params.to && !to) setTo(placeFromParam(params.to, places));
  }, [places]); // eslint-disable-line react-hooks/exhaustive-deps

  const useHere = async () => {
    setLocating(true);
    setLocationOff(false);
    const p = await currentPosition();
    setLocating(false);
    if (!p) return setLocationOff(true);
    setFrom({ id: "here", name: t.ondemand.myLocation, region: "", kind: "landmark", lat: p.lat, lng: p.lng });
    setPickerKey((k) => k + 1);
  };

  const quote = useCallback(async () => {
    if (!supabase || !from || !to) return setQuotes(null);
    setFailure(null);
    const { data, error } = await supabase.rpc("quote_ride", {
      p_pickup_lat: from.lat, p_pickup_lng: from.lng, p_dropoff_lat: to.lat, p_dropoff_lng: to.lng,
    });
    if (error) return setFailure(error.message || t.common.error);
    const q = data as Quote[];
    setQuotes(q);
    setChoice((cur) => (cur && q.some((x) => x.vehicle_class === cur) ? cur : q[0]?.vehicle_class ?? null));
  }, [from, to, t]);

  useEffect(() => { void quote(); }, [quote]);

  if (!session) {
    return (
      <Screen>
        <Notice>{t.common.signInRequired}</Notice>
        <Button label={t.account.signIn} onPress={() => router.push("/sign-in")} />
      </Screen>
    );
  }
  if (!places) return <Loading />;

  const chosen = quotes?.find((q) => q.vehicle_class === choice) ?? null;

  const askForQuotes = async () => {
    if (!from || !to || !chosen) return;
    setBusy(true);
    setFailure(null);
    const { data, error } = await supabase!.rpc("request_quotes", {
      p_class: chosen.vehicle_class,
      p_pickup_name: from.name, p_pickup_lat: from.lat, p_pickup_lng: from.lng, p_pickup_note: note.trim() || null,
      p_dropoff_name: to.name, p_dropoff_lat: to.lat, p_dropoff_lng: to.lng,
      p_idempotency_key: `${requestKey}-q`,
    });
    setBusy(false);
    if (error) return setFailure(error.message || t.common.error);
    router.replace({ pathname: "/quotes/[id]", params: { id: data as string } });
  };

  const request = async () => {
    if (how === "quotes") return askForQuotes();
    if (!from || !to || !chosen) return;
    setBusy(true);
    setFailure(null);
    const { data, error } = await supabase!.rpc("request_ride", {
      p_class: chosen.vehicle_class,
      p_pickup_name: from.name, p_pickup_lat: from.lat, p_pickup_lng: from.lng, p_pickup_note: note.trim() || null,
      p_dropoff_name: to.name, p_dropoff_lat: to.lat, p_dropoff_lng: to.lng,
      p_idempotency_key: requestKey,
    });
    setBusy(false);
    if (error) return setFailure(error.message || t.common.error);
    router.replace({ pathname: "/ride/[id]", params: { id: data as string } });
  };

  return (
    <Screen>
      <PlacePicker key={`from-${pickerKey}`} label={t.ondemand.pickup} value={from} onChange={setFrom} places={places}
        exclude={to ? [to.id] : []} exact />
      {from?.id !== "here" ? (
        <View style={{ marginTop: -space.md, marginBottom: space.md, alignItems: "flex-start" }}>
          <Button variant="quiet" label={locating ? t.ondemand.locating : `⌖ ${t.ondemand.useMyLocation}`} disabled={locating}
            onPress={() => void useHere()} />
        </View>
      ) : null}
      {locationOff ? <Notice tone="warning">{t.ondemand.locationDenied}</Notice> : null}
      {from ? <LiveMap center={from} pickup={from} drivers={drivers} /> : null}
      <Field label={t.ondemand.pickupNote} placeholder={t.ondemand.pickupNotePlaceholder} value={note} onChangeText={setNote} maxLength={200} />
      <PlacePicker label={t.ondemand.dropoff} value={to} onChange={setTo} places={places} exclude={from ? [from.id] : []} exact />

      {quotes && quotes.length ? (
        <>
          <SectionTitle>{t.ondemand.choose}</SectionTitle>
          <View accessibilityRole="radiogroup" style={{ gap: space.sm, marginBottom: space.lg }}>
            {quotes.map((q) => {
              const selected = q.vehicle_class === choice;
              return (
                <Pressable key={q.vehicle_class} accessibilityRole="radio" accessibilityState={{ checked: selected }}
                  onPress={() => setChoice(q.vehicle_class)}
                  style={({ pressed }) => ({
                    flexDirection: "row", alignItems: "center", gap: space.md, paddingVertical: space.sm, paddingHorizontal: space.md, borderRadius: radius.lg,
                    borderWidth: selected ? 2 : 1, borderColor: selected ? c.brand : c.border,
                    backgroundColor: selected ? c.brandSoft : c.surface, opacity: pressed ? 0.85 : 1,
                  })}>
                  <VehicleArt kind={CLASS_ART[q.vehicle_class]} width={66} />
                  <View style={{ flex: 1 }}>
                    <Text style={[type.subheading, { color: c.text }]}>{t.ondemand.classes[q.vehicle_class]}</Text>
                    <Text style={[type.small, { color: c.textMuted }]}>{t.ondemand.classHints[q.vehicle_class]}</Text>
                    <Text style={[type.small, { color: q.drivers_nearby ? c.success : c.textMuted, marginTop: 2 }]}>
                      {t.ondemand.nearby(q.drivers_nearby)}
                    </Text>
                  </View>
                  <View style={{ alignItems: "flex-end" }}>
                    <Text style={[type.subheading, { color: c.text }]}>{formatMoney(q.fare_minor, q.currency)}</Text>
                    <Text style={[type.small, { color: c.textMuted }]}>{t.ondemand.minutes(minutes(q.duration_s))}</Text>
                  </View>
                </Pressable>
              );
            })}
          </View>
          {chosen ? (
            <>
              <Text style={[type.small, { color: c.textSoft, marginBottom: space.sm }]}>
                {`${formatDistance(chosen.distance_m)} · ${t.ondemand.payNote}${chosen.night ? ` ${t.ondemand.nightNote}` : ""}`}
              </Text>
              {chosen.drivers_nearby === 0 ? <Notice>{t.ondemand.noneNearby}</Notice> : null}
              {wallet?.fees_enabled && (wallet.fees[chosen.vehicle_class] ?? 0) > 0 ? (
                <>
                  <Text style={[type.small, { color: c.textMuted, marginBottom: space.sm }]}>
                    {t.wallet.feeOnAccept(formatMoney(wallet.fees[chosen.vehicle_class], chosen.currency))}
                  </Text>
                  {wallet.balance_minor < wallet.fees[chosen.vehicle_class] ? (
                    <View style={{ marginBottom: space.md }}>
                      <Notice tone="warning">{t.wallet.lowBalance(formatMoney(wallet.fees[chosen.vehicle_class], chosen.currency))}</Notice>
                      <Button variant="secondary" label={t.wallet.openWallet} onPress={() => router.push("/wallet")} />
                    </View>
                  ) : null}
                </>
              ) : null}
            </>
          ) : null}
        </>
      ) : null}

      {chosen ? (
        <View style={{ marginBottom: space.md, gap: space.sm }}>
          <Segmented<"quick" | "quotes"> label={t.quotes.how} value={how} onChange={setHow}
            options={[{ value: "quick", label: t.quotes.quick }, { value: "quotes", label: t.quotes.getQuotes }]} />
          <Text style={[type.small, { color: c.textMuted }]}>{how === "quick" ? t.quotes.quickHint : t.quotes.getQuotesHint}</Text>
        </View>
      ) : null}
      {failure ? <Notice tone="danger">{failure}</Notice> : null}
      {failure && isRestricted(failure) ? <Button variant="quiet" label={t.standing.seeStanding} onPress={() => router.push("/standing")} /> : null}
      {chosen ? (
        <Button label={how === "quick"
            ? t.ondemand.request(t.ondemand.classes[chosen.vehicle_class], formatMoney(chosen.fare_minor, chosen.currency))
            : t.quotes.ask(t.ondemand.classes[chosen.vehicle_class])}
          loading={busy} onPress={() => void request()} />
      ) : null}
      {from && to ? <View style={{ marginTop: space.lg }}><OtherWays from={from} to={to} /></View> : null}
    </Screen>
  );
}
