import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, Field, Loading, Notice, Screen, SectionTitle } from "../../components/ui";
import { PlacePicker } from "../../components/PlacePicker";
import { useAuth } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import type { VehicleClass } from "../../i18n/en";
import { supabase } from "../../lib/supabase";
import { usePlaces } from "../../lib/places";
import { currentPosition } from "../../lib/location";
import { formatMoney, newRequestKey, placeFromParam, placeParam, upcomingDays, type Place } from "../../lib/rides";
import { minutes, type Quote } from "../../lib/ondemand";
import { useWallet } from "../../lib/wallet";
import { usePresence } from "../../lib/presence";
import { CLASS_ART, VehicleArt } from "../../components/VehicleArt";
import type { ArtKind } from "../../components/art";
import { radius, space, type, useColors } from "../../theme/tokens";
import { isRestricted } from "../../lib/fees";
import { LiveMap } from "../../components/LiveMap";
import { useDriversNear } from "../../lib/useDriversNear";
import { useOtherWays, type Found } from "../../lib/useOtherWays";

type Choice = VehicleClass | "shared" | "transit";
const isOnDemand = (c: Choice | null): c is VehicleClass => c === "car" || c === "motorbike" || c === "tuktuk";

// One page for every way to travel now, the way ride apps lay it out: where from, where to, then a
// single list of options with estimated prices (boda, tuk-tuk, taxi, shared ride, matatu and bus),
// then one big button. Booking choices only appear once they matter.
export default function RequestRide() {
  const c = useColors();
  const { t } = useI18n();
  const o = t.ondemand;
  const { session } = useAuth();
  const presence = usePresence();
  const { wallet } = useWallet(session?.user.id ?? null);
  const params = useLocalSearchParams<{ from?: string; to?: string; class?: VehicleClass }>();
  const { places } = usePlaces();
  const [from, setFrom] = useState<Place | null>(null);
  const [to, setTo] = useState<Place | null>(null);
  const [note, setNote] = useState("");
  const [noteOpen, setNoteOpen] = useState(false);
  const [locating, setLocating] = useState(false);
  const [locationOff, setLocationOff] = useState(false);
  const [quotes, setQuotes] = useState<Quote[] | null>(null);
  const [choice, setChoice] = useState<Choice | null>(params.class ?? null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [requestKey] = useState(newRequestKey);
  const [pickerKey, setPickerKey] = useState(0);
  const [how, setHow] = useState<"quick" | "quotes">("quick");
  const drivers = useDriversNear(from, isOnDemand(choice) ? choice : null);
  const { shared, transit } = useOtherWays(from, to);

  // Start from the search the person already made, if they came from another screen.
  useEffect(() => {
    if (!places) return;
    if (params.from && !from) setFrom(placeFromParam(params.from, places));
    if (params.to && !to) setTo(placeFromParam(params.to, places));
  }, [places]); // eslint-disable-line react-hooks/exhaustive-deps

  // Most people book from where they stand: try the phone's position once, without asking twice.
  useEffect(() => {
    if (params.from) return;
    void (async () => {
      const p = await currentPosition();
      if (p) setFrom((cur) => cur ?? { id: "here", name: t.ondemand.myLocation, region: "", kind: "landmark", lat: p.lat, lng: p.lng });
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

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
    setChoice((cur) => (cur && (!isOnDemand(cur) || q.some((x) => x.vehicle_class === cur)) ? cur : q[0]?.vehicle_class ?? null));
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

  const chosen = isOnDemand(choice) ? quotes?.find((q) => q.vehicle_class === choice) ?? null : null;
  const fee = chosen && wallet?.fees_enabled ? wallet.fees[chosen.vehicle_class] ?? 0 : 0;
  const short = !!wallet && fee > 0 && wallet.balance_minor < fee;
  const today = upcomingDays(new Date(), 1)[0];

  const book = async () => {
    if (!from || !to || !chosen) return;
    setBusy(true);
    setFailure(null);
    const common = {
      p_class: chosen.vehicle_class,
      p_pickup_name: from.name, p_pickup_lat: from.lat, p_pickup_lng: from.lng, p_pickup_note: note.trim() || null,
      p_dropoff_name: to.name, p_dropoff_lat: to.lat, p_dropoff_lng: to.lng,
    };
    const { data, error } = how === "quick"
      ? await supabase!.rpc("request_ride", { ...common, p_idempotency_key: requestKey })
      : await supabase!.rpc("request_quotes", { ...common, p_idempotency_key: `${requestKey}-q` });
    setBusy(false);
    if (presence.online) void presence.refresh();
    if (error) return setFailure(error.message || t.common.error);
    router.replace({ pathname: how === "quick" ? "/ride/[id]" : "/quotes/[id]", params: { id: data as string } });
  };
  const openShared = () => router.push({ pathname: "/travel/results",
    params: { from: placeParam(from!), to: placeParam(to!), day: today, slot: "any", seats: "1" } });
  const openTransit = () => router.push({ pathname: "/transit", params: { from: placeParam(from!), to: placeParam(to!) } });

  const foundLine = (f: Found, unit: (k: number) => string) =>
    f === null ? o.ways.checking : f.count === 0 ? o.ways.noneToday : unit(f.count);

  return (
    <Screen>
      {/* 1. Where from and where to */}
      <PlacePicker key={`from-${pickerKey}`} label={o.pickup} value={from} onChange={setFrom} places={places}
        exclude={to ? [to.id] : []} exact />
      {from?.id !== "here" ? (
        <View style={{ marginTop: -space.md, marginBottom: space.md, alignItems: "flex-start" }}>
          <Button variant="quiet" label={locating ? o.locating : `⌖ ${o.useMyLocation}`} disabled={locating} onPress={() => void useHere()} />
        </View>
      ) : null}
      {locationOff ? <Notice tone="warning">{o.locationDenied}</Notice> : null}
      <PlacePicker label={o.dropoff} value={to} onChange={setTo} places={places} exclude={from ? [from.id] : []} exact />

      {!to ? (
        <>
          <Text style={[type.small, { color: c.textMuted, marginBottom: space.md }]}>{o.ways.chooseDestination}</Text>
          {from ? <LiveMap center={from} pickup={from} drivers={drivers} /> : null}
        </>
      ) : null}

      {/* 2. Every way to get there, in one list */}
      {from && to ? (
        <>
          <SectionTitle>{o.ways.title}</SectionTitle>
          <View accessibilityRole="radiogroup" style={{ gap: space.sm, marginBottom: space.md }}>
            {quotes === null ? <Text style={[type.small, { color: c.textMuted }]}>{o.ways.checking}</Text> : null}
            {(quotes ?? []).map((q) => (
              <Option key={q.vehicle_class} art={CLASS_ART[q.vehicle_class]} selected={choice === q.vehicle_class}
                onPress={() => setChoice(q.vehicle_class)}
                title={o.classes[q.vehicle_class]} hint={o.classHints[q.vehicle_class]}
                status={o.nearby(q.drivers_nearby)} statusGood={q.drivers_nearby > 0}
                price={o.ways.about(formatMoney(q.fare_minor, q.currency))} sub={o.minutes(minutes(q.duration_s))} />
            ))}
            <Option art="share" selected={choice === "shared"} onPress={() => setChoice("shared")}
              title={o.ways.shared} hint={o.ways.sharedHint}
              status={foundLine(shared, o.ways.sharedToday)} statusGood={!!shared && shared.count > 0}
              price={shared?.fromMinor != null ? o.ways.from(formatMoney(shared.fromMinor)) : null} sub={shared?.fromMinor != null ? o.ways.perPerson : null} />
            <Option art="bus" selected={choice === "transit"} onPress={() => setChoice("transit")}
              title={o.ways.transit} hint={o.ways.transitHint}
              status={foundLine(transit, o.ways.transitToday)} statusGood={!!transit && transit.count > 0}
              price={transit?.fromMinor != null ? o.ways.from(formatMoney(transit.fromMinor)) : null} sub={transit?.fromMinor != null ? o.ways.perPerson : null} />
          </View>
          <Text style={[type.caption, { color: c.textMuted, marginBottom: space.lg }]}>{o.ways.estimateNote}</Text>
        </>
      ) : null}

      {/* 3. Boda, tuk-tuk or taxi: how to book, then one button */}
      {chosen && from && to ? (
        <>
          <SectionTitle>{o.ways.howTitle}</SectionTitle>
          <View accessibilityRole="radiogroup" style={{ gap: space.sm, marginBottom: space.md }}>
            <HowOption selected={how === "quick"} onPress={() => setHow("quick")} icon="flash-outline"
              title={o.ways.requestNow} hint={o.ways.requestNowHint(formatMoney(chosen.fare_minor, chosen.currency))} />
            <HowOption selected={how === "quotes"} onPress={() => setHow("quotes")} icon="pricetags-outline"
              title={o.ways.askPrices} hint={o.ways.askPricesHint} />
          </View>

          {noteOpen ? (
            <Field label={o.pickupNote} placeholder={o.pickupNotePlaceholder} value={note} onChangeText={setNote} maxLength={200} />
          ) : (
            <Pressable accessibilityRole="button" onPress={() => setNoteOpen(true)} hitSlop={6}
              style={{ flexDirection: "row", alignItems: "center", gap: space.xs, marginBottom: space.md }}>
              <Ionicons name="chatbox-ellipses-outline" size={18} color={c.brand} />
              <Text style={[type.small, { color: c.brand, fontWeight: "600" }]}>{o.ways.addNote}</Text>
            </Pressable>
          )}

          <LiveMap center={from} pickup={from} drivers={drivers} />

          {chosen.drivers_nearby === 0 ? <Notice>{o.noneNearby}</Notice> : null}
          {fee > 0 ? (
            <Text style={[type.small, { color: c.textMuted, marginBottom: space.sm }]}>{t.wallet.feeOnAccept(formatMoney(fee, chosen.currency))}</Text>
          ) : null}
          {short ? (
            <View style={{ marginBottom: space.md }}>
              <Notice tone="warning">{t.wallet.lowBalance(formatMoney(fee, chosen.currency))}</Notice>
              <Button variant="secondary" label={t.wallet.openWallet} onPress={() => router.push("/wallet")} />
            </View>
          ) : null}
          {presence.online ? <Notice>{t.presence.bookingTakesOffline}</Notice> : null}
          {failure ? <Notice tone="danger">{failure}</Notice> : null}
          {failure && isRestricted(failure) ? <Button variant="quiet" label={t.standing.seeStanding} onPress={() => router.push("/standing")} /> : null}
          <Button loading={busy} onPress={() => void book()}
            label={how === "quick"
              ? o.request(o.classes[chosen.vehicle_class], formatMoney(chosen.fare_minor, chosen.currency))
              : t.quotes.ask(o.classes[chosen.vehicle_class])} />
          <Text style={[type.caption, { color: c.textMuted, marginTop: space.sm, textAlign: "center" }]}>{o.payNote}</Text>
        </>
      ) : null}

      {/* 3. Shared ride or matatu and bus: open the full list for that trip */}
      {choice === "shared" && from && to ? (
        <Button label={o.ways.seeShared(shared?.count ?? 0)} onPress={openShared} />
      ) : null}
      {choice === "transit" && from && to ? (
        <Button label={o.ways.seeTransit(transit?.count ?? 0)} onPress={openTransit} />
      ) : null}
      {!chosen && failure ? <Notice tone="danger">{failure}</Notice> : null}
    </Screen>
  );
}

/** One way to travel: picture, name, who is around, and the estimated price. */
function Option({ art, title, hint, status, statusGood, price, sub, selected, onPress }: {
  art: ArtKind; title: string; hint: string; status: string; statusGood: boolean;
  price: string | null; sub: string | null; selected: boolean; onPress: () => void;
}) {
  const c = useColors();
  return (
    <Pressable accessibilityRole="radio" accessibilityState={{ checked: selected }} accessibilityLabel={[title, status, price].filter(Boolean).join(", ")}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row", alignItems: "center", gap: space.md, paddingVertical: space.sm, paddingHorizontal: space.md, borderRadius: radius.lg,
        borderWidth: selected ? 2 : 1, borderColor: selected ? c.brand : c.border,
        backgroundColor: selected ? c.brandSoft : c.surface, opacity: pressed ? 0.85 : 1,
      })}>
      <VehicleArt kind={art} width={62} />
      <View style={{ flex: 1 }}>
        <Text style={[type.subheading, { color: c.text }]}>{title}</Text>
        <Text style={[type.small, { color: c.textMuted }]}>{hint}</Text>
        <Text style={[type.small, { color: statusGood ? c.success : c.textMuted, marginTop: 2 }]}>{status}</Text>
      </View>
      {price ? (
        <View style={{ alignItems: "flex-end", maxWidth: 110 }}>
          <Text style={[type.subheading, { color: c.text, textAlign: "right" }]}>{price}</Text>
          {sub ? <Text style={[type.small, { color: c.textMuted }]}>{sub}</Text> : null}
        </View>
      ) : null}
    </Pressable>
  );
}

/** Request now, or ask drivers for prices: a clear card each, rather than a two-word switch. */
function HowOption({ icon, title, hint, selected, onPress }: {
  icon: "flash-outline" | "pricetags-outline"; title: string; hint: string; selected: boolean; onPress: () => void;
}): ReactNode {
  const c = useColors();
  return (
    <Pressable accessibilityRole="radio" accessibilityState={{ checked: selected }} onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row", alignItems: "flex-start", gap: space.md, padding: space.md, borderRadius: radius.lg,
        borderWidth: selected ? 2 : 1, borderColor: selected ? c.brand : c.border,
        backgroundColor: selected ? c.brandSoft : c.surface, opacity: pressed ? 0.85 : 1,
      })}>
      <Ionicons name={selected ? "radio-button-on" : "radio-button-off"} size={22} color={selected ? c.brand : c.textMuted} />
      <View style={{ flex: 1 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.xs }}>
          <Ionicons name={icon} size={18} color={c.text} />
          <Text style={[type.subheading, { color: c.text }]}>{title}</Text>
        </View>
        <Text style={[type.small, { color: c.textMuted, marginTop: 2 }]}>{hint}</Text>
      </View>
    </Pressable>
  );
}
