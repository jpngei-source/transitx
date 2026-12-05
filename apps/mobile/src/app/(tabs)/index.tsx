import { Pressable, StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useState } from "react";
import { Button, Card, Screen, Segmented, TrustBadgeChip } from "../../components/ui";
import { usePresence } from "../../lib/presence";
import { VehicleArt } from "../../components/VehicleArt";
import type { ArtKind } from "../../components/art";
import { DriveHome } from "../../components/DriveHome";
import { PLACEHOLDER_NAME, useAuth, type AppMode } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import { services } from "../../features";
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

  return (
    <Screen>
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <HomeTitle text={t.home.greeting(name)} />
          {badge ? <TrustBadgeChip badge={badge} /> : null}
        </View>
      </View>
      <View style={{ marginBottom: space.xl }}>
        <Segmented<AppMode>
          label={t.account.mode}
          value={mode}
          onChange={(m) => {
            setAskOffline(m === "travel" && presence.online);
            void setMode(m);
          }}
          options={[
            { value: "travel", label: t.modes.travel },
            { value: "provide", label: t.modes.provide },
          ]}
        />
      </View>
      {askOffline && presence.online && mode === "travel" ? (
        <Card style={{ marginBottom: space.lg, borderColor: c.success }}>
          <Text style={[type.subheading, { color: c.text }]}>{t.presence.switchedTitle}</Text>
          <Text style={[type.small, { color: c.textSoft, marginTop: space.xs, marginBottom: space.md }]}>{t.presence.switchedBody}</Text>
          <Button label={t.presence.goOffline} loading={leaving}
            onPress={async () => { setLeaving(true); await presence.goOffline(); setLeaving(false); setAskOffline(false); }} />
          <Button variant="quiet" label={t.presence.stayOnline} onPress={() => setAskOffline(false)} />
        </Card>
      ) : null}
      {mode === "travel" ? <TravelHome /> : <DriveHome />}
    </Screen>
  );
}

function HomeTitle({ text }: { text: string }) {
  const c = useColors();
  return <Text accessibilityRole="header" style={[type.title, { color: c.text, marginBottom: space.sm }]}>{text}</Text>;
}

function TravelHome() {
  const c = useColors();
  const dark = useIsDark();
  const { t } = useI18n();
  const { setMode } = useAuth();
  const tiles: { kind: ArtKind; label: string; enabled: boolean; go?: () => void }[] = [
    { kind: "boda", label: t.home.tiles.boda, enabled: services.onDemand, go: () => router.push({ pathname: "/ride/request", params: { class: "motorbike" } }) },
    { kind: "tuktuk", label: t.home.tiles.tuktuk, enabled: services.onDemand, go: () => router.push({ pathname: "/ride/request", params: { class: "tuktuk" } }) },
    { kind: "taxi", label: t.home.tiles.taxi, enabled: services.onDemand, go: () => router.push({ pathname: "/ride/request", params: { class: "car" } }) },
    { kind: "share", label: t.home.tiles.share, enabled: services.rideSharing, go: () => router.push("/travel/search") },
    { kind: "bus", label: t.home.tiles.bus, enabled: services.publicTransport, go: () => router.push("/transit") },
    { kind: "cargo", label: t.home.tiles.cargo, enabled: services.cargo, go: () => router.push("/cargo") },
  ];
  const tint = (k: ArtKind) => (dark ? tints[k].dark : tints[k].light);

  return (
    <>
      {/* The main way in, as in other ride apps: say where you're going and get a ride now. */}
      <Pressable
        accessibilityRole="search"
        accessibilityLabel={`${t.home.whereTo} ${t.home.whereToHint}`}
        disabled={!services.onDemand}
        onPress={() => router.push("/ride/request")}
        style={({ pressed }) => [styles.search, shadow, { backgroundColor: c.surface, opacity: pressed ? 0.9 : 1 }]}
      >
        <View style={[styles.searchIcon, { backgroundColor: c.brand }]}>
          <Ionicons name="search" size={20} color={c.onBrand} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={[type.heading, { color: c.text }]}>{t.home.whereTo}</Text>
          <Text style={[type.small, { color: c.textMuted }]} numberOfLines={1}>{t.home.whereToHint}</Text>
        </View>
        <View style={[styles.nowChip, { backgroundColor: c.brandSoft }]}>
          <Ionicons name="time" size={14} color={c.brand} />
          <Text style={[type.caption, { color: c.brand, fontWeight: "700" }]}>{t.home.now}</Text>
        </View>
      </Pressable>

      <Text accessibilityRole="header" style={[type.subheading, { color: c.text, marginTop: space.xl, marginBottom: space.md }]}>{t.home.ways}</Text>
      <View style={styles.grid}>
        {tiles.map((tile) => (
          <Pressable
            key={tile.kind}
            accessibilityRole="button"
            accessibilityLabel={tile.enabled ? tile.label : `${tile.label}, ${t.home.comingSoon}`}
            accessibilityState={{ disabled: !tile.enabled }}
            disabled={!tile.enabled}
            onPress={tile.go}
            style={({ pressed }) => [styles.tile, { backgroundColor: tint(tile.kind), transform: [{ scale: pressed ? 0.97 : 1 }] }]}
          >
            {!tile.enabled ? (
              <View style={[styles.soon, { backgroundColor: c.surface }]}>
                <Text style={[type.caption, { color: c.textMuted, fontSize: 10 }]}>{t.home.soon}</Text>
              </View>
            ) : null}
            <VehicleArt kind={tile.kind} width={84} dim={!tile.enabled} />
            <Text style={[type.small, { color: tile.enabled ? c.text : c.textMuted, fontWeight: "600", marginTop: space.xs }]} numberOfLines={1}>
              {tile.label}
            </Text>
          </Pressable>
        ))}
      </View>

      {/* Road help: one slim row, so it is there in a breakdown without crowding the screen. */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${t.roadHelp.homeRow} ${t.roadHelp.homeRowHint}`}
        onPress={() => router.push("/road-help")}
        style={({ pressed }) => [styles.help, { backgroundColor: c.dangerSoft, opacity: pressed ? 0.85 : 1 }]}
      >
        <Ionicons name="construct" size={22} color={c.danger} />
        <View style={{ flex: 1 }}>
          <Text style={[type.subheading, { color: c.text }]}>{t.roadHelp.homeRow}</Text>
          <Text style={[type.small, { color: c.textSoft }]} numberOfLines={1}>{t.roadHelp.homeRowHint}</Text>
        </View>
        <Ionicons name="chevron-forward" size={20} color={c.textMuted} />
      </Pressable>

      {services.rideSharing ? (
        <Promo
          art="share" tintKey="share" title={t.home.shareTitle} body={t.home.shareBody} cta={t.home.shareCta}
          onPress={() => router.push("/travel/search")}
        />
      ) : null}
      <Promo
        art="boda" tintKey="taxi" title={t.home.earnTitle} body={t.home.earnBody} cta={t.home.earnCta}
        onPress={() => void setMode("provide")}
      />
    </>
  );
}

function Promo({ art, tintKey, title, body, cta, onPress }: {
  art: ArtKind; tintKey: keyof typeof tints; title: string; body: string; cta: string; onPress: () => void;
}) {
  const c = useColors();
  const dark = useIsDark();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${body}`}
      onPress={onPress}
      style={({ pressed }) => [styles.promo, { backgroundColor: dark ? tints[tintKey].dark : tints[tintKey].light, opacity: pressed ? 0.9 : 1 }]}
    >
      <View style={{ flex: 1, paddingRight: space.sm }}>
        <Text style={[type.subheading, { color: c.text }]}>{title}</Text>
        <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>{body}</Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4, marginTop: space.md }}>
          <Text style={[type.small, { color: c.brand, fontWeight: "700" }]}>{cta}</Text>
          <Ionicons name="arrow-forward" size={16} color={c.brand} />
        </View>
      </View>
      <VehicleArt kind={art} width={110} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  help: { flexDirection: "row", alignItems: "center", gap: space.md, padding: space.md, borderRadius: radius.lg, marginTop: space.lg },
  header: { flexDirection: "row", alignItems: "flex-start", marginBottom: space.lg },
  search: { flexDirection: "row", alignItems: "center", gap: space.md, minHeight: 76, borderRadius: radius.xl, paddingHorizontal: space.md, paddingVertical: space.md },
  searchIcon: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  nowChip: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: space.sm, paddingVertical: 6, borderRadius: radius.pill },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
  tile: { flexBasis: "31%", flexGrow: 1, borderRadius: radius.lg, paddingTop: space.md, paddingBottom: space.sm, alignItems: "center", minHeight: 110 },
  soon: { position: "absolute", top: 6, right: 6, paddingHorizontal: 6, paddingVertical: 2, borderRadius: radius.pill, zIndex: 1 },
  promo: { flexDirection: "row", alignItems: "center", borderRadius: radius.xl, padding: space.lg, marginTop: space.lg },
});
