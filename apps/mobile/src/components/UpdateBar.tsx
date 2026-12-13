import { Pressable, Text, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useAppUpdates } from "../lib/appUpdates";
import { useI18n } from "../i18n";
import { minTouch, radius, space, type, useColors } from "../theme/tokens";

// A slim bar at the top of every screen when a newer Sojona is ready: "Restart" for an update the
// app has already downloaded, "Download" when a new APK is needed. It can be closed until next time.
export function UpdateBar() {
  const c = useColors();
  const { t } = useI18n();
  const { readyToRestart, newerApk, restart, openDownload, dismissed, dismiss } = useAppUpdates();
  if (dismissed || (!readyToRestart && !newerApk)) return null;
  // A new APK wins: an over-the-air update can't replace it.
  const apk = !!newerApk;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm, backgroundColor: c.brandSoft, borderColor: c.brand,
      borderWidth: 1, borderRadius: radius.md, paddingLeft: space.md, marginBottom: space.md }}>
      <Ionicons name={apk ? "download-outline" : "sparkles-outline"} size={18} color={c.brand} />
      <Text style={[type.small, { color: c.text, fontWeight: "600", flex: 1 }]} numberOfLines={2}>
        {apk ? t.updates.newApk : t.updates.ready}
      </Text>
      <Pressable accessibilityRole="button" accessibilityLabel={apk ? t.updates.download : t.updates.restart}
        onPress={apk ? openDownload : restart}
        style={({ pressed }) => ({ minHeight: minTouch, justifyContent: "center", paddingHorizontal: space.sm, opacity: pressed ? 0.6 : 1 })}>
        <Text style={[type.small, { color: c.brand, fontWeight: "700" }]}>{apk ? t.updates.download : t.updates.restart}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={t.updates.later} onPress={dismiss} hitSlop={8}
        style={({ pressed }) => ({ minHeight: minTouch, justifyContent: "center", paddingRight: space.md, opacity: pressed ? 0.6 : 1 })}>
        <Ionicons name="close" size={18} color={c.textMuted} />
      </Pressable>
    </View>
  );
}
