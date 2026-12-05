import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { router, usePathname } from "expo-router";
import { usePresence } from "../lib/presence";
import { useAuth } from "../auth/AuthProvider";
import { useI18n } from "../i18n";
import { minTouch, radius, space, type, useColors } from "../theme/tokens";

// A slim bar on every screen while the person is online as a rider, so nobody forgets they are
// still taking requests, with a one-tap way off. Hidden on the Go online screen, Drive & Earn's home
// and during a ride.
export function OnlineBar() {
  const c = useColors();
  const { t } = useI18n();
  const path = usePathname();
  const { online, goOffline } = usePresence();
  const { mode } = useAuth();
  const [busy, setBusy] = useState(false);
  // Drive & Earn's home already shows the online card, so the bar would only repeat it there.
  const providerHome = mode === "provide" && path === "/";
  if (!online || providerHome || path.startsWith("/drive/online") || path.startsWith("/ride/")) return null;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm, backgroundColor: c.successSoft, borderColor: c.success,
      borderWidth: 1, borderRadius: radius.md, paddingLeft: space.md, marginBottom: space.md }}>
      <Pressable accessibilityRole="button" accessibilityLabel={t.presence.bar} onPress={() => router.push("/drive/online")}
        style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: space.sm, minHeight: minTouch }}>
        <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: c.success }} />
        <Text style={[type.small, { color: c.text, fontWeight: "600", flex: 1 }]} numberOfLines={1}>{t.presence.bar}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" disabled={busy}
        onPress={async () => { setBusy(true); await goOffline(); setBusy(false); }}
        style={({ pressed }) => ({ minHeight: minTouch, justifyContent: "center", paddingHorizontal: space.md, opacity: pressed || busy ? 0.6 : 1 })}>
        <Text style={[type.small, { color: c.brand, fontWeight: "700" }]}>{t.presence.goOffline}</Text>
      </Pressable>
    </View>
  );
}
