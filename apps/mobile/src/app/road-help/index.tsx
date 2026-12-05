import { useCallback, useEffect, useState } from "react";
import { Linking, Pressable, Text, View } from "react-native";
import { router } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, Card, ChipGroup, EmptyState, Loading, Notice, Screen, SectionTitle } from "../../components/ui";
import { PlacePicker } from "../../components/PlacePicker";
import { RoadHelpMap } from "../../components/RoadHelpMap";
import { useAuth } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import { supabase } from "../../lib/supabase";
import { usePlaces } from "../../lib/places";
import { currentPosition, type Point } from "../../lib/location";
import { formatDistance, formatMoney, type Place } from "../../lib/rides";
import {
  displayPhone, EMERGENCY_NUMBERS, openFor, ROAD_HELP_CATEGORIES, ROAD_HELP_ICONS, type RoadHelpCategory, type RoadHelpListing,
} from "../../lib/roadHelp";
import { radius, space, type, useColors } from "../../theme/tokens";

type Access = { unlocked_until: string | null; contacts_fee_minor: number; fee_ready: boolean };
type Filter = RoadHelpCategory | "all";

// Road help: something went wrong on the road. Emergency numbers first (always free), then mechanics,
// towing, tyre repair, spare parts, fuel, hospitals and ambulances near the person, nearest first.
// Names, distances and live positions are free; contacts open for 24 hours for one small payment.
export default function RoadHelp() {
  const c = useColors();
  const { t } = useI18n();
  const r = t.roadHelp;
  const { session } = useAuth();
  const { places } = usePlaces();
  const [here, setHere] = useState<Point | null>(null);
  const [locating, setLocating] = useState(true);
  const [place, setPlace] = useState<Place | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [radiusKm, setRadiusKm] = useState(50);
  const [rows, setRows] = useState<RoadHelpListing[] | null>(null);
  const [access, setAccess] = useState<Access | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [short, setShort] = useState(false);
  const [busy, setBusy] = useState(false);

  const locate = useCallback(async () => {
    setLocating(true);
    const p = await currentPosition();
    setLocating(false);
    if (p) {
      setHere(p);
      setPlace(null);
    }
  }, []);
  useEffect(() => { void locate(); }, [locate]);

  const center: Point | null = here ?? (place ? { lat: place.lat, lng: place.lng } : null);

  const load = useCallback(async () => {
    if (!supabase || !session || !center) return;
    setFailure(null);
    const [near, acc] = await Promise.all([
      supabase.rpc("road_help_near", { p_lat: center.lat, p_lng: center.lng, p_category: filter === "all" ? null : filter, p_radius_km: radiusKm }),
      supabase.rpc("road_help_access").single(),
    ]);
    if (near.error || acc.error) return setFailure(near.error?.message || acc.error?.message || t.common.error);
    setRows(near.data as RoadHelpListing[]);
    const a = acc.data as { unlocked_until: string | null; contacts_fee_minor: number | string; fee_ready: boolean };
    setAccess({ ...a, contacts_fee_minor: Number(a.contacts_fee_minor) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, center?.lat, center?.lng, filter, radiusKm, t]);
  useEffect(() => { setRows(null); void load(); }, [load]);

  const unlock = async () => {
    setBusy(true);
    setShort(false);
    const { error } = await supabase!.rpc("unlock_road_help");
    setBusy(false);
    if (error) {
      if (error.hint === "fee_short") setShort(true);
      return setFailure(error.message || t.common.error);
    }
    await load();
  };

  const emergency = (
    <Card style={{ marginBottom: space.lg }}>
      <Text style={[type.small, { color: c.textSoft, fontWeight: "600", marginBottom: space.sm }]}>{r.emergencyTitle}</Text>
      <View style={{ flexDirection: "row", gap: space.sm }}>
        {EMERGENCY_NUMBERS.map((e) => (
          <Pressable key={e.number} accessibilityRole="button" accessibilityLabel={`${r.call} ${r.emergency[e.key]} ${e.number}`}
            onPress={() => void Linking.openURL(`tel:${e.number}`)}
            style={({ pressed }) => ({ flex: 1, alignItems: "center", paddingVertical: space.sm, borderRadius: radius.md,
              backgroundColor: c.dangerSoft, opacity: pressed ? 0.8 : 1 })}>
            <Text style={[type.heading, { color: c.danger }]}>{e.number}</Text>
            <Text style={[type.caption, { color: c.danger, textAlign: "center" }]} numberOfLines={2}>{r.emergency[e.key]}</Text>
          </Pressable>
        ))}
      </View>
    </Card>
  );

  if (!session) {
    return (
      <Screen>
        {emergency}
        <Notice>{t.common.signInRequired}</Notice>
        <Button label={t.account.signIn} onPress={() => router.push("/sign-in")} />
      </Screen>
    );
  }

  const open = access?.unlocked_until ?? null;
  const fee = access?.contacts_fee_minor ?? 0;

  return (
    <Screen>
      {emergency}

      {/* Where the person is: GPS first, or a place they choose. */}
      {locating && !center ? (
        <Text style={[type.small, { color: c.textMuted, marginBottom: space.md }]}>{r.locating}</Text>
      ) : !here ? (
        <>
          <Notice>{r.noLocation}</Notice>
          {places ? <PlacePicker label={r.where} value={place} onChange={setPlace} places={places} exact /> : <Loading />}
          <Button variant="quiet" label={r.useMyLocation} onPress={() => void locate()} />
        </>
      ) : null}

      <ChipGroup<Filter> label={r.title} scroll value={filter} onChange={setFilter}
        options={[{ value: "all" as Filter, label: r.all }, ...ROAD_HELP_CATEGORIES.map((k) => ({ value: k as Filter, label: r.categories[k] }))]} />

      {/* Or let nearby businesses come to you. */}
      <Card style={{ marginBottom: space.lg }}>
        <Text style={[type.subheading, { color: c.text }]}>{r.ask.entryTitle}</Text>
        <Text style={[type.small, { color: c.textSoft, marginTop: space.xs, marginBottom: space.md }]}>{r.ask.entryHint}</Text>
        <Button variant="secondary" label={r.ask.entryButton}
          onPress={() => router.push({ pathname: "/road-help/ask", params: filter === "all" ? {} : { category: filter } })} />
      </Card>

      {!center ? null : rows === null && !failure ? <Loading /> : (
        <>
          {rows && rows.length ? <RoadHelpMap center={center} rows={rows} /> : null}

          {failure ? <Notice tone="danger">{failure}</Notice> : null}
          {short ? <Button variant="secondary" label={r.topUp} onPress={() => router.push("/wallet")} /> : null}

          {rows && rows.length > 0 ? (
            open ? (
              <Text style={[type.small, { color: c.success, fontWeight: "600", marginBottom: space.md }]}>{r.openFor(openFor(open))}</Text>
            ) : (
              <Card style={{ marginBottom: space.lg }}>
                <Text style={[type.subheading, { color: c.text }]}>{r.locked}</Text>
                <Text style={[type.small, { color: c.textSoft, marginTop: space.xs, marginBottom: space.md }]}>{r.unlockHint}</Text>
                <Button label={fee > 0 ? r.unlock(formatMoney(fee, "KES")) : r.unlockNoFee} loading={busy} onPress={() => void unlock()} />
              </Card>
            )
          ) : null}

          {rows && rows.length === 0 ? (
            <>
              <EmptyState icon="construct-outline" title={r.none} hint={r.noneHint} />
              {radiusKm < 200 ? <Button variant="secondary" label={r.farther} onPress={() => setRadiusKm(200)} /> : null}
            </>
          ) : rows ? (
            <>
              <SectionTitle>{r.near(rows.length)}</SectionTitle>
              {rows.map((x) => <HelpCard key={x.listing_id} x={x} />)}
              {radiusKm < 200 ? <Button variant="quiet" label={r.farther} onPress={() => setRadiusKm(200)} /> : null}
            </>
          ) : null}
        </>
      )}

      <View style={{ marginTop: space.xl }}>
        <Button variant="quiet" label={r.listYours} onPress={() => router.push("/road-help/listings")} />
      </View>
    </Screen>
  );
}

function HelpCard({ x }: { x: RoadHelpListing }) {
  const c = useColors();
  const { t } = useI18n();
  const r = t.roadHelp;
  const live = x.online && x.live_lat != null && x.live_lng != null;
  const target = live ? `${x.live_lat},${x.live_lng}` : `${x.lat},${x.lng}`;
  return (
    <Card style={{ marginBottom: space.md }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
        <Ionicons name={ROAD_HELP_ICONS[x.category] as keyof typeof Ionicons.glyphMap} size={22} color={c.brand} />
        <Text style={[type.subheading, { color: c.text, flex: 1 }]}>{x.name}</Text>
        <Text style={[type.small, { color: c.textMuted }]}>{formatDistance(x.distance_m)}</Text>
      </View>
      <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>
        {[r.categories[x.category], x.hours].filter(Boolean).join(" · ")}
      </Text>
      {live ? (
        <Text style={[type.small, { color: c.success, fontWeight: "600", marginTop: space.xs }]}>
          {`${r.liveNow} · ${t.ondemand.map.seen(x.seen_seconds ?? 0)}`}
        </Text>
      ) : (
        <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>{r.usually(x.location_name)}</Text>
      )}
      {x.notes ? <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>{x.notes}</Text> : null}
      <View style={{ flexDirection: "row", gap: space.sm, marginTop: space.md }}>
        {x.phone ? (
          <View style={{ flex: 1 }}>
            <Button label={`${r.call} ${displayPhone(x.phone)}`} onPress={() => void Linking.openURL(`tel:+${x.phone}`)} />
          </View>
        ) : null}
        <View style={{ flex: x.phone ? 0 : 1, minWidth: 120 }}>
          <Button variant="secondary" label={r.directions}
            onPress={() => void Linking.openURL(`https://www.google.com/maps/dir/?api=1&destination=${target}`)} />
        </View>
      </View>
      {x.phone2 ? (
        <Button variant="quiet" label={`${r.call} ${displayPhone(x.phone2)}`} onPress={() => void Linking.openURL(`tel:+${x.phone2}`)} />
      ) : null}
    </Card>
  );
}
