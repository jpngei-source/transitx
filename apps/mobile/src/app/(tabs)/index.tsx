import { Pressable, StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useEffect, useState } from "react";
import { Button, Card, Screen, TrustBadgeChip } from "../../components/ui";
import { usePresence } from "../../lib/presence";
import { VehicleArt } from "../../components/VehicleArt";
import type { ArtKind } from "../../components/art";
import { DriveHome } from "../../components/DriveHome";
import { LiveMap } from "../../components/LiveMap";
import { PLACEHOLDER_NAME, useAuth } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import type { VehicleClass } from "../../i18n/en";
import { services } from "../../features";
import { currentPosition, type Point } from "../../lib/location";
import { useDriversNear } from "../../lib/useDriversNear";
import { formatMoney, placeParam } from "../../lib/rides";
import { supabase } from "../../lib/supabase";
import { useSavedPlaces, type SavedKind } from "../../lib/savedPlaces";
import { radius, shadow, space, tints, type, useColors, useIsDark } from "../../theme/tokens";

export default function Home() {
  const { t } = useI18n();
  const c = useColors();
  const { profile, badge, mode, setMode } = useAuth();
  const presence = usePresence();
  // Switching to Travel while online as a rider: ask once whether to go offline too.
  const [askOffline, setAskOffline] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const name = profile && profile.display_name !== PLACEHOLDER_NAME ? profile.display_name.split(" ")[0] : undefined;
  const travelling = mode === "travel";
  const switchTo = travelling ? "provide" : "travel";

  return (
    <Screen>
      {/* One line at the top: who you are, and a single button to switch between travelling and earning. */}
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text accessibilityRole="header" style={[type.title, { color: c.text }]} numberOfLines={2}>{t.home.greeting(name)}</Text>
          {badge ? <View style={{ marginTop: space.xs }}><TrustBadgeChip badge={badge} /></View> : null}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t.modes[switchTo]}
          onPress={() => {
            setAskOffline(switchTo === "travel" && presence.online);
            void setMode(switchTo);
          }}
          style={({ pressed }) => [styles.modePill, { backgroundColor: travelling ? c.text : c.brandSoft, opacity: pressed ? 0.85 : 1 }]}
        >
          <Ionicons name={travelling ? "car-sport" : "navigate"} size={16} color={travelling ? c.surface : c.brand} />
          <Text style={[type.small, { color: travelling ? c.surface : c.brand, fontWeight: "700" }]}>{t.modes[switchTo]}</Text>
        </Pressable>
      </View>
      {askOffline && presence.online && travelling ? (
        <Card style={{ marginBottom: space.lg, borderColor: c.success }}>
          <Text style={[type.subheading, { color: c.text }]}>{t.presence.switchedTitle}</Text>
          <Text style={[type.small, { color: c.textSoft, marginTop: space.xs, marginBottom: space.md }]}>{t.presence.switchedBody}</Text>
          <Button label={t.presence.goOffline} loading={leaving}
            onPress={async () => { setLeaving(true); await presence.goOffline(); setLeaving(false); setAskOffline(false); }} />
          <Button variant="quiet" label={t.presence.stayOnline} onPress={() => setAskOffline(false)} />
        </Card>
      ) : null}
      {travelling ? <TravelHome /> : <DriveHome />}
    </Screen>
  );
}

/** The lowest fare for each kind of ride, as the owner set it, so each tile can say "from KSh 100". */
function useStartingFares(signedIn: boolean): Partial<Record<VehicleClass, number>> {
  const [fares, setFares] = useState<Partial<Record<VehicleClass, number>>>({});
  useEffect(() => {
    if (!supabase || !signedIn) return;
    let live = true;
    void supabase.from("fare_rules").select("vehicle_class, minimum_minor").eq("country_code", "KE").eq("active", true)
      .then(({ data, error }) => {
        if (!live || error || !data) return;
        setFares(Object.fromEntries(data.map((r) => [r.vehicle_class, Number(r.minimum_minor)])));
      });
    return () => { live = false; };
  }, [signedIn]);
  return fares;
}

function TravelHome() {
  const c = useColors();
  const dark = useIsDark();
  const { t } = useI18n();
  const h = t.home;
  const { session } = useAuth();
  const signedIn = !!session;
  const saved = useSavedPlaces();
  const fares = useStartingFares(signedIn);
  const [here, setHere] = useState<Point | null>(null);
  const drivers = useDriversNear(signedIn && services.onDemand ? here : null, null, 15_000);

  // Where you are, once, so the map can show who is around before you ask for anything.
  useEffect(() => {
    if (!services.onDemand || !signedIn) return;
    let live = true;
    void currentPosition().then((p) => { if (live && p) setHere(p); });
    return () => { live = false; };
  }, [signedIn]);

  const price = (k: VehicleClass) => (fares[k] != null ? h.fromPrice(formatMoney(fares[k]!)) : " ");
  const tiles: { kind: ArtKind; label: string; sub: string; enabled: boolean; go: () => void }[] = [
    { kind: "boda", label: h.tiles.boda, sub: price("motorbike"), enabled: services.onDemand, go: () => router.push({ pathname: "/ride/request", params: { class: "motorbike" } }) },
    { kind: "tuktuk", label: h.tiles.tuktuk, sub: price("tuktuk"), enabled: services.onDemand, go: () => router.push({ pathname: "/ride/request", params: { class: "tuktuk" } }) },
    { kind: "taxi", label: h.tiles.taxi, sub: price("car"), enabled: services.onDemand, go: () => router.push({ pathname: "/ride/request", params: { class: "car" } }) },
    { kind: "share", label: h.shareShort, sub: h.splitCost, enabled: services.rideSharing, go: () => router.push("/travel/search") },
  ];
  const chips: { icon: keyof typeof Ionicons.glyphMap; label: string; enabled: boolean; go: () => void; danger?: boolean }[] = [
    { icon: "bus", label: h.tiles.bus, enabled: services.publicTransport, go: () => router.push("/transit") },
    { icon: "cube", label: h.moveCargo, enabled: services.cargo, go: () => router.push("/cargo") },
    { icon: "construct", label: h.roadHelp, enabled: true, go: () => router.push("/road-help"), danger: true },
  ];
  const tint = (k: ArtKind) => (dark ? tints[k].dark : tints[k].light);

  const openSaved = (kind: SavedKind) => {
    const place = saved?.[kind];
    if (place && services.onDemand) router.push({ pathname: "/ride/request", params: { to: placeParam(place) } });
    else router.push({ pathname: "/places/set", params: { kind } });
  };

  return (
    <>
      {/* Map first: who is around right now, before you type anything. */}
      {here && signedIn ? (
        <View style={[styles.map, { backgroundColor: c.surface }]}>
          <LiveMap center={here} drivers={drivers} height={210} />
        </View>
      ) : null}

      {/* The main way in, as in other ride apps: say where you're going and get a ride now. */}
      <Pressable
        accessibilityRole="search"
        accessibilityLabel={`${h.whereTo} ${h.whereToHint}`}
        disabled={!services.onDemand}
        onPress={() => router.push("/ride/request")}
        style={({ pressed }) => [styles.search, shadow, { backgroundColor: c.surface, opacity: pressed ? 0.9 : 1 }]}
      >
        <View style={[styles.searchIcon, { backgroundColor: c.brand }]}>
          <Ionicons name="search" size={20} color={c.onBrand} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={[type.heading, { color: c.text }]}>{h.whereTo}</Text>
          <Text style={[type.small, { color: c.textMuted }]} numberOfLines={1}>{h.whereToHint}</Text>
        </View>
        <View style={[styles.nowChip, { backgroundColor: c.brandSoft }]}>
          <Ionicons name="time" size={14} color={c.brand} />
          <Text style={[type.caption, { color: c.brand, fontWeight: "700" }]}>{h.now}</Text>
        </View>
      </Pressable>

      {/* Home and Work: one tap to a ride there, once saved. */}
      <View style={styles.savedRow}>
        {(["home", "work"] as const).map((kind) => {
          const place = saved?.[kind];
          const label = kind === "home" ? h.homePlace : h.workPlace;
          return (
            <Pressable
              key={kind}
              accessibilityRole="button"
              accessibilityLabel={place ? `${label}, ${place.name}` : `${h.addPlace} ${label}`}
              accessibilityHint={place ? h.changePlaceHint : undefined}
              onPress={() => openSaved(kind)}
              onLongPress={() => router.push({ pathname: "/places/set", params: { kind } })}
              style={({ pressed }) => [styles.saved, { backgroundColor: c.surface, borderColor: c.border, opacity: pressed ? 0.85 : 1 }]}
            >
              <Ionicons name={kind === "home" ? "home" : "briefcase"} size={18} color={c.brand} />
              <View style={{ flex: 1 }}>
                <Text style={[type.small, { color: c.text, fontWeight: "700" }]}>{label}</Text>
                <Text style={[type.caption, { color: c.textMuted }]} numberOfLines={1}>{place ? place.name : h.addPlace}</Text>
              </View>
            </Pressable>
          );
        })}
      </View>

      <View style={styles.grid}>
        {tiles.map((tile) => (
          <Pressable
            key={tile.kind}
            accessibilityRole="button"
            accessibilityLabel={tile.enabled ? `${tile.label}, ${tile.sub}` : `${tile.label}, ${h.comingSoon}`}
            accessibilityState={{ disabled: !tile.enabled }}
            disabled={!tile.enabled}
            onPress={tile.go}
            style={({ pressed }) => [styles.tile, { backgroundColor: tint(tile.kind), transform: [{ scale: pressed ? 0.97 : 1 }] }]}
          >
            {!tile.enabled ? (
              <View style={[styles.soon, { backgroundColor: c.surface }]}>
                <Text style={[type.caption, { color: c.textMuted, fontSize: 10 }]}>{h.soon}</Text>
              </View>
            ) : null}
            <VehicleArt kind={tile.kind} width={64} dim={!tile.enabled} />
            <Text style={[type.small, { color: tile.enabled ? c.text : c.textMuted, fontWeight: "700", marginTop: space.xs }]} numberOfLines={1}>
              {tile.label}
            </Text>
            <Text style={[type.caption, { color: c.textMuted, fontSize: 11 }]} numberOfLines={1}>{tile.enabled ? tile.sub : " "}</Text>
          </Pressable>
        ))}
      </View>

      {/* Everything else in one quiet row, so it is there when needed without crowding the screen. */}
      <View style={styles.chips}>
        {chips.filter((x) => x.enabled).map((chip) => (
          <Pressable
            key={chip.label}
            accessibilityRole="button"
            accessibilityLabel={chip.label}
            onPress={chip.go}
            style={({ pressed }) => [styles.chip, {
              backgroundColor: chip.danger ? c.dangerSoft : c.surface, borderColor: chip.danger ? c.dangerSoft : c.border, opacity: pressed ? 0.85 : 1,
            }]}
          >
            <Ionicons name={chip.icon} size={20} color={chip.danger ? c.danger : c.brand} />
            <Text style={[type.caption, { color: c.text, fontWeight: "600", textAlign: "center" }]} numberOfLines={2}>{chip.label}</Text>
          </Pressable>
        ))}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", gap: space.md, marginBottom: space.lg },
  modePill: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.pill, minHeight: 40 },
  map: { borderRadius: radius.xl, overflow: "hidden", marginBottom: space.md },
  search: { flexDirection: "row", alignItems: "center", gap: space.md, minHeight: 76, borderRadius: radius.xl, paddingHorizontal: space.md, paddingVertical: space.md },
  searchIcon: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  nowChip: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: space.sm, paddingVertical: 6, borderRadius: radius.pill },
  savedRow: { flexDirection: "row", gap: space.sm, marginTop: space.md },
  saved: { flex: 1, flexDirection: "row", alignItems: "center", gap: space.sm, borderWidth: 1, borderRadius: radius.lg, paddingHorizontal: space.md, paddingVertical: space.sm, minHeight: 52 },
  grid: { flexDirection: "row", gap: space.sm, marginTop: space.lg },
  tile: { flex: 1, borderRadius: radius.lg, paddingTop: space.md, paddingBottom: space.sm, paddingHorizontal: 4, alignItems: "center", minHeight: 112 },
  soon: { position: "absolute", top: 6, right: 6, paddingHorizontal: 6, paddingVertical: 2, borderRadius: radius.pill, zIndex: 1 },
  chips: { flexDirection: "row", gap: space.sm, marginTop: space.sm },
  chip: { flex: 1, alignItems: "center", justifyContent: "center", gap: 4, borderWidth: 1, borderRadius: radius.lg, paddingHorizontal: space.xs, paddingVertical: space.sm, minHeight: 64 },
});
