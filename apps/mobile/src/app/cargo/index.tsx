import { useCallback, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, Card, EmptyState, Loading, Notice, Screen } from "../../components/ui";
import { useAuth } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import { supabase } from "../../lib/supabase";
import { formatKenyaDateTime, formatMoney } from "../../lib/rides";
import type { MyCargoRequest } from "../../lib/cargo";
import { space, type, useColors } from "../../theme/tokens";

// The cargo owner's requests and jobs, newest first.
export default function MyCargo() {
  const c = useColors();
  const { t, language } = useI18n();
  const { session } = useAuth();
  const [items, setItems] = useState<MyCargoRequest[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    if (!supabase || !session) return;
    const { data, error } = await supabase.rpc("my_cargo_requests");
    if (error) return setFailed(true);
    setFailed(false);
    setItems((data as MyCargoRequest[]).map((r) => ({ ...r, lowest_minor: r.lowest_minor == null ? null : Number(r.lowest_minor),
      agreed_minor: r.agreed_minor == null ? null : Number(r.agreed_minor) })));
  }, [session]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  if (!session) {
    return (
      <Screen>
        <Notice>{t.common.signInRequired}</Notice>
        <Button label={t.account.signIn} onPress={() => router.push("/sign-in")} />
      </Screen>
    );
  }
  if (failed) {
    return (
      <Screen>
        <Notice tone="danger">{t.common.error}</Notice>
        <Button label={t.common.retry} onPress={() => void load()} />
      </Screen>
    );
  }
  if (!items) return <Loading />;

  const s = t.cargo;
  return (
    <Screen>
      <Button label={s.send} onPress={() => router.push("/cargo/new")} />
      <View style={{ height: space.lg }} />
      {items.length === 0 ? <EmptyState icon="cube-outline" title={s.none} hint={s.noneHint} /> : null}
      {items.map((r) => {
        const status = r.job_status ? s.jobStatuses[r.job_status] : s.statuses[r.status];
        const price = r.agreed_minor != null ? formatMoney(r.agreed_minor, r.currency)
          : r.quotes > 0 && r.lowest_minor != null ? `${s.quotesCount(r.quotes)} · ${s.from_(formatMoney(r.lowest_minor, r.currency))}` : null;
        const live = r.status === "open" || r.job_status === "agreed" || r.job_status === "collected";
        return (
          <Pressable key={r.request_id} accessibilityRole="button"
            onPress={() => r.job_id ? router.push({ pathname: "/cargo/job/[id]", params: { id: r.job_id } })
              : router.push({ pathname: "/cargo/[id]", params: { id: r.request_id } })}>
            <Card style={{ marginBottom: space.md, opacity: live ? 1 : 0.7 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
                <Ionicons name="cube-outline" size={22} color={c.brand} />
                <Text style={[type.subheading, { color: c.text, flex: 1 }]}>{`${r.pickup_name} → ${r.dropoff_name}`}</Text>
                <Ionicons name="chevron-forward" size={18} color={c.textMuted} />
              </View>
              <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]} numberOfLines={1}>
                {`${s.types[r.cargo_type]} · ${s.tonnes(r.weight_kg)} · ${r.description}`}
              </Text>
              <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>
                {[status, price, s.readyAt(formatKenyaDateTime(r.ready_at, language))].filter(Boolean).join(" · ")}
              </Text>
            </Card>
          </Pressable>
        );
      })}
    </Screen>
  );
}
