import { useCallback, useEffect, useState } from "react";
import { Linking, Text, View } from "react-native";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, Card, ChipGroup, Field, Loading, Notice, Screen, SectionTitle } from "../../components/ui";
import { PlacePicker } from "../../components/PlacePicker";
import { useAuth } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import { supabase } from "../../lib/supabase";
import { usePlaces } from "../../lib/places";
import { currentPosition, type Point } from "../../lib/location";
import { formatDistance, formatMoney, type Place } from "../../lib/rides";
import { displayPhone, ROAD_HELP_REQUEST_CATEGORIES, ROAD_HELP_ICONS, type MyRoadHelpRequestRow, type RoadHelpCategory } from "../../lib/roadHelp";
import { space, type, useColors } from "../../theme/tokens";

// "Ask for help": the person in trouble posts what they need and where they are. Businesses of that
// kind nearby offer to help; the person picks one. On the match both pay (the person KSh 20, at most
// once a day; a business without a paid listing KSh 20) and they see each other's number.
export default function AskRoadHelp() {
  const c = useColors();
  const { t } = useI18n();
  const r = t.roadHelp;
  const a = r.ask;
  const { session } = useAuth();
  const { places } = usePlaces();
  const params = useLocalSearchParams<{ category?: string }>();
  const [rows, setRows] = useState<MyRoadHelpRequestRow[] | null>(null);
  const [fee, setFee] = useState(0);
  const [openUntil, setOpenUntil] = useState<string | null>(null);
  const [category, setCategory] = useState<RoadHelpCategory>(
    ROAD_HELP_REQUEST_CATEGORIES.includes(params.category as RoadHelpCategory) ? (params.category as RoadHelpCategory) : "mechanic");
  const [note, setNote] = useState("");
  const [here, setHere] = useState<Point | null>(null);
  const [locating, setLocating] = useState(true);
  const [place, setPlace] = useState<Place | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "info" | "danger"; text: string; topUp?: boolean } | null>(null);

  const load = useCallback(async () => {
    if (!supabase || !session) return;
    const [mine, acc] = await Promise.all([supabase.rpc("my_road_help_request"), supabase.rpc("road_help_access").single()]);
    if (mine.error || acc.error) return setMessage({ tone: "danger", text: mine.error?.message || acc.error?.message || t.common.error });
    setRows(mine.data as MyRoadHelpRequestRow[]);
    const x = acc.data as { unlocked_until: string | null; contacts_fee_minor: number | string };
    setFee(Number(x.contacts_fee_minor));
    setOpenUntil(x.unlocked_until);
  }, [session, t]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  // While a request is open, check for new offers every 15 seconds.
  const waiting = rows?.[0]?.status === "open";
  useEffect(() => {
    if (!waiting) return;
    const id = setInterval(() => void load(), 15_000);
    return () => clearInterval(id);
  }, [waiting, load]);

  useEffect(() => {
    void (async () => {
      const p = await currentPosition();
      setLocating(false);
      if (p) setHere(p);
    })();
  }, []);

  if (!session) {
    return (
      <Screen>
        <Notice>{t.common.signInRequired}</Notice>
        <Button label={t.account.signIn} onPress={() => router.push("/sign-in")} />
      </Screen>
    );
  }
  if (!rows) return <Loading />;

  const send = async () => {
    const at = here ?? (place ? { lat: place.lat, lng: place.lng } : null);
    if (!at) return setMessage({ tone: "danger", text: r.needLocation });
    setBusy("send");
    setMessage(null);
    const { error } = await supabase!.rpc("request_road_help", {
      p_category: category, p_lat: at.lat, p_lng: at.lng, p_location_name: here ? null : place?.name ?? null, p_note: note.trim() || null,
    });
    setBusy(null);
    if (error) return setMessage({ tone: "danger", text: error.message || t.common.error });
    setNote("");
    await load();
  };

  const choose = async (offerId: string) => {
    setBusy(offerId);
    setMessage(null);
    const { error } = await supabase!.rpc("accept_road_help_offer", { p_offer: offerId });
    setBusy(null);
    if (error) return setMessage({ tone: "danger", text: error.message || t.common.error, topUp: error.hint === "fee_short" });
    await load();
  };

  const cancel = async (id: string) => {
    setBusy("cancel");
    const { error } = await supabase!.rpc("cancel_road_help_request", { p_id: id });
    setBusy(null);
    if (error) return setMessage({ tone: "danger", text: error.message || t.common.error });
    await load();
  };

  const req = rows[0];
  const notices = (
    <>
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
      {message?.topUp ? <Button variant="secondary" label={r.topUp} onPress={() => router.push("/wallet")} /> : null}
    </>
  );

  // Matched: show the chosen business with call and directions.
  if (req && req.status === "matched") {
    const chosen = rows.find((x) => x.offer_status === "accepted");
    return (
      <Screen>
        {notices}
        <Card style={{ marginBottom: space.lg }}>
          <Text style={[type.small, { color: c.success, fontWeight: "600" }]}>{a.matched}</Text>
          <Text style={[type.heading, { color: c.text, marginTop: space.xs }]}>{chosen?.listing_name}</Text>
          <Text style={[type.small, { color: c.textSoft, marginTop: space.xs, marginBottom: space.md }]}>
            {[r.categories[req.category], chosen?.distance_m != null ? r.away(formatDistance(chosen.distance_m)) : null].filter(Boolean).join(" · ")}
          </Text>
          {chosen?.phone ? (
            <Button label={`${r.call} ${displayPhone(chosen.phone)}`} onPress={() => void Linking.openURL(`tel:+${chosen.phone}`)} />
          ) : null}
          {chosen?.phone2 ? (
            <Button variant="quiet" label={`${r.call} ${displayPhone(chosen.phone2)}`} onPress={() => void Linking.openURL(`tel:+${chosen.phone2}`)} />
          ) : null}
          {chosen?.lat != null && chosen.lng != null ? (
            <Button variant="secondary" label={r.directions}
              onPress={() => void Linking.openURL(`https://www.google.com/maps/dir/?api=1&destination=${chosen.lat},${chosen.lng}`)} />
          ) : null}
          <Text style={[type.small, { color: c.textMuted, marginTop: space.sm }]}>{a.matchedHint}</Text>
        </Card>
        <Button variant="quiet" label={a.askAgain} onPress={() => setRows([])} />
      </Screen>
    );
  }

  // Waiting for offers.
  if (req && req.status === "open") {
    const offers = rows.filter((x) => x.offer_id && x.offer_status === "offered");
    const payNow = openUntil ? 0 : fee;
    return (
      <Screen>
        {notices}
        <Card style={{ marginBottom: space.lg }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
            <Ionicons name={ROAD_HELP_ICONS[req.category] as keyof typeof Ionicons.glyphMap} size={22} color={c.brand} />
            <Text style={[type.subheading, { color: c.text, flex: 1 }]}>{a.waitingTitle(r.categories[req.category])}</Text>
          </View>
          {req.note ? <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>{`“${req.note}”`}</Text> : null}
          <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>{a.waitingHint}</Text>
        </Card>

        <SectionTitle>{offers.length ? a.offers(offers.length) : a.noOffersYet}</SectionTitle>
        {offers.length === 0 ? <Text style={[type.small, { color: c.textMuted, marginBottom: space.lg }]}>{a.noOffersHint}</Text> : null}
        {offers.map((o) => (
          <Card key={o.offer_id} style={{ marginBottom: space.md }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
              <Text style={[type.subheading, { color: c.text, flex: 1 }]}>{o.listing_name}</Text>
              {o.distance_m != null ? <Text style={[type.small, { color: c.textMuted }]}>{formatDistance(o.distance_m)}</Text> : null}
            </View>
            {o.online ? <Text style={[type.small, { color: c.success, fontWeight: "600", marginTop: space.xs }]}>{r.liveNow}</Text> : null}
            <View style={{ marginTop: space.md }}>
              <Button label={payNow > 0 ? a.choose(formatMoney(payNow, "KES")) : a.chooseFree} loading={busy === o.offer_id}
                disabled={busy !== null} onPress={() => void choose(o.offer_id!)} />
            </View>
          </Card>
        ))}
        {offers.length ? <Text style={[type.small, { color: c.textMuted, marginBottom: space.lg }]}>{payNow > 0 ? a.chooseHint : a.chooseHintPaid}</Text> : null}
        <Button variant="quiet" label={a.cancel} loading={busy === "cancel"} onPress={() => void cancel(req.request_id)} />
        <Button variant="quiet" label={a.orCall} onPress={() => router.back()} />
      </Screen>
    );
  }

  // No request yet: the form.
  return (
    <Screen>
      <Text style={[type.small, { color: c.textSoft, marginBottom: space.lg }]}>{a.intro(fee > 0 ? formatMoney(fee, "KES") : null)}</Text>
      {notices}
      <ChipGroup<RoadHelpCategory> label={a.what} value={category} onChange={setCategory}
        options={ROAD_HELP_REQUEST_CATEGORIES.map((k) => ({ value: k, label: r.categories[k] }))} />
      {locating ? (
        <Text style={[type.small, { color: c.textMuted, marginBottom: space.md }]}>{r.locating}</Text>
      ) : here ? (
        <Text style={[type.small, { color: c.success, fontWeight: "600", marginBottom: space.md }]}>{a.usingLocation}</Text>
      ) : places ? (
        <>
          <Notice>{r.noLocation}</Notice>
          <PlacePicker label={r.where} value={place} onChange={setPlace} places={places} exact />
        </>
      ) : <Loading />}
      <Field label={a.note} placeholder={a.notePlaceholder} value={note} onChangeText={setNote} maxLength={200} multiline />
      <Button label={a.send} loading={busy === "send"} disabled={locating || (!here && !place)} onPress={() => void send()} />
    </Screen>
  );
}
