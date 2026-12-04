import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, Field, Notice, Screen } from "../../components/ui";
import { useAuth } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import { supabase } from "../../lib/supabase";
import { space, type, useColors } from "../../theme/tokens";

// One to five stars and an optional comment for the other side of a completed trip.
export default function RateTrip() {
  const c = useColors();
  const { t } = useI18n();
  const { session } = useAuth();
  // The same screen rates a shared-ride booking, an on-demand ride (ride=1) or a cargo job (cargo=1).
  const { booking, name, ride, cargo } = useLocalSearchParams<{ booking: string; name?: string; ride?: string; cargo?: string }>();
  const [stars, setStars] = useState(0);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  if (!session) return <Screen><Notice>{t.common.signInRequired}</Notice></Screen>;

  const submit = async () => {
    setBusy(true);
    setFailure(null);
    const text = comment.trim() || null;
    const { error } = cargo === "1"
      ? await supabase!.rpc("rate_cargo_job", { p_job: booking, p_stars: stars, p_comment: text })
      : ride === "1"
      ? await supabase!.rpc("rate_ride", { p_ride: booking, p_stars: stars, p_comment: text })
      : await supabase!.rpc("rate_trip", { p_booking: booking, p_stars: stars, p_comment: text });
    setBusy(false);
    if (error) return setFailure(error.message || t.common.error);
    setDone(true);
  };

  if (done) {
    return (
      <Screen>
        <Notice>{t.safety.thanks}</Notice>
        <Button label={t.tabs.trips} onPress={() => router.replace("/trips")} />
      </Screen>
    );
  }

  return (
    <Screen>
      <Text accessibilityRole="header" style={[type.heading, { color: c.text, marginBottom: space.lg }]}>
        {t.safety.rateQuestion(name ?? "")}
      </Text>
      <View accessibilityRole="radiogroup" style={{ flexDirection: "row", gap: space.sm, marginBottom: space.xl }}>
        {[1, 2, 3, 4, 5].map((k) => (
          <Pressable key={k} accessibilityRole="radio" accessibilityState={{ checked: stars === k }}
            accessibilityLabel={t.safety.stars(k)} onPress={() => setStars(k)} hitSlop={6}
            style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}>
            <Ionicons name={k <= stars ? "star" : "star-outline"} size={40} color={k <= stars ? c.warning : c.textMuted} />
          </Pressable>
        ))}
      </View>
      <Field label={t.safety.comment} help={t.safety.commentHint} value={comment} onChangeText={setComment} multiline maxLength={300} />
      {failure ? <Notice tone="danger">{failure}</Notice> : null}
      <Button label={t.safety.submit} loading={busy} disabled={stars === 0} onPress={() => void submit()} />
    </Screen>
  );
}
