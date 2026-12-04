import { Pressable, StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, Card, Notice, Screen, Segmented, TrustBadgeChip } from "../../components/ui";
import { PLACEHOLDER_NAME, useAuth, type AppMode } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import { searchEnabled, services } from "../../features";
import { isBackendConfigured } from "../../lib/supabase";
import { radius, space, type, useColors } from "../../theme/tokens";

type Tile = { key: keyof typeof services; icon: keyof typeof Ionicons.glyphMap; title: string; hint: string };

export default function Home() {
  const { t } = useI18n();
  const { profile, badge, mode, setMode } = useAuth();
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
          onChange={(m) => void setMode(m)}
          options={[
            { value: "travel", label: t.modes.travel },
            { value: "provide", label: t.modes.provide },
          ]}
        />
      </View>
      {mode === "travel" ? <TravelHome /> : <ProviderHome />}
    </Screen>
  );
}

function HomeTitle({ text }: { text: string }) {
  const c = useColors();
  return <Text accessibilityRole="header" style={[type.title, { color: c.text, marginBottom: space.sm }]}>{text}</Text>;
}

function TravelHome() {
  const c = useColors();
  const { t } = useI18n();
  const tiles: Tile[] = [
    { key: "rideSharing", icon: "car-outline", title: t.home.rideSharing, hint: t.home.rideSharingHint },
    { key: "publicTransport", icon: "bus-outline", title: t.home.publicTransport, hint: t.home.publicTransportHint },
    { key: "onDemand", icon: "flash-outline", title: t.home.onDemand, hint: t.home.onDemandHint },
    { key: "cargo", icon: "cube-outline", title: t.home.cargo, hint: t.home.cargoHint },
  ];
  return (
    <>
      <View
        accessibilityRole="search"
        accessibilityState={{ disabled: !searchEnabled }}
        style={[styles.search, { backgroundColor: c.surface, borderColor: c.border, opacity: searchEnabled ? 1 : 0.7 }]}
      >
        <Ionicons name="search" size={20} color={c.textMuted} />
        <Text style={[type.body, { color: c.textMuted }]}>{t.home.whereTo}</Text>
      </View>
      {!searchEnabled ? <Notice>{t.home.searchSoon}</Notice> : null}

      <Text style={[type.subheading, { color: c.text, marginBottom: space.md }]}>{t.home.services}</Text>
      <View style={styles.grid}>
        {tiles.map((tile) => {
          const enabled = services[tile.key];
          return (
            <Pressable
              key={tile.key}
              accessibilityRole="button"
              accessibilityState={{ disabled: !enabled }}
              accessibilityHint={enabled ? tile.hint : t.home.comingSoon}
              disabled={!enabled}
              style={({ pressed }) => [
                styles.tile,
                { backgroundColor: c.surface, borderColor: c.border, opacity: pressed ? 0.85 : 1 },
              ]}
            >
              <View style={[styles.tileIcon, { backgroundColor: c.brandSoft }]}>
                <Ionicons name={tile.icon} size={26} color={c.brand} />
              </View>
              <Text style={[type.subheading, { color: c.text }]}>{tile.title}</Text>
              <Text style={[type.small, { color: c.textMuted }]} numberOfLines={2}>{tile.hint}</Text>
              {!enabled ? (
                <Text style={[type.caption, { color: c.warning, marginTop: space.xs }]}>{t.home.comingSoon}</Text>
              ) : null}
            </Pressable>
          );
        })}
      </View>
    </>
  );
}

function ProviderHome() {
  const c = useColors();
  const { t } = useI18n();
  const { session } = useAuth();
  return (
    <Card>
      <Text style={[type.heading, { color: c.text, marginBottom: space.sm }]}>{t.home.providerTitle}</Text>
      <Text style={[type.body, { color: c.textSoft, marginBottom: space.lg }]}>
        {session ? t.home.providerIntro : t.home.signInToProvide}
      </Text>
      {session ? (
        <Button label={t.home.openVerification} onPress={() => router.push("/verification")} />
      ) : isBackendConfigured ? (
        <Button label={t.account.signIn} onPress={() => router.push("/sign-in")} />
      ) : (
        <Notice tone="warning">{t.common.backendMissing}</Notice>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "flex-start", marginBottom: space.lg },
  search: {
    flexDirection: "row", alignItems: "center", gap: space.sm, minHeight: 56,
    borderWidth: 1, borderRadius: radius.lg, paddingHorizontal: space.lg, marginBottom: space.md,
  },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: space.md },
  tile: { flexBasis: "47%", flexGrow: 1, borderWidth: 1, borderRadius: radius.lg, padding: space.lg, gap: space.xs, minHeight: 150 },
  tileIcon: { width: 44, height: 44, borderRadius: radius.md, alignItems: "center", justifyContent: "center", marginBottom: space.sm },
});
