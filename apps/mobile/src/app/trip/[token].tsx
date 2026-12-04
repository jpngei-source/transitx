import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { Button, Card, Loading, Notice, Screen } from "../../components/ui";
import { useI18n } from "../../i18n";
import type { Strings } from "../../i18n/en";
import { supabase } from "../../lib/supabase";
import { displayPlate, formatKenyaDateTime } from "../../lib/rides";
import { space, type, useColors } from "../../theme/tokens";

type Status = keyof Strings["safety"]["statuses"];
type Shared = {
  status: Status; origin_name: string; destination_name: string; departs_at: string; arrives_at: string;
  started_at: string | null; completed_at: string | null; sharer_name: string; sharer_role: string;
  driver_name: string; vehicle: string; plate: string | null; pickup_name: string | null; pickup_eta: string | null;
  dropoff_name: string | null; dropoff_eta: string | null;
};

const REFRESH_MS = 60_000;

// The page someone opens from a shared-trip link. No sign-in; refreshes every minute while open.
export default function SharedTrip() {
  const c = useColors();
  const { t, language } = useI18n();
  const { token } = useLocalSearchParams<{ token: string }>();
  const [trip, setTrip] = useState<Shared | null>(null);
  const [state, setState] = useState<"loading" | "ok" | "gone" | "error">("loading");

  const load = useCallback(async () => {
    if (!supabase || !token) return setState("error");
    const { data, error } = await supabase.rpc("shared_trip", { p_token: token });
    if (error) return setState("error");
    const row = (data as Shared[] | null)?.[0];
    setTrip(row ?? null);
    setState(row ? "ok" : "gone");
  }, [token]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  if (state === "loading") return <Loading />;
  if (state === "gone") return <Screen><Notice tone="warning">{t.safety.sharedGone}</Notice></Screen>;
  if (state === "error" || !trip) {
    return (
      <Screen>
        <Notice tone="danger">{t.common.error}</Notice>
        <Button label={t.common.retry} onPress={() => void load()} />
      </Screen>
    );
  }

  const line = (label: string, value: string) => (
    <View style={{ flexDirection: "row", gap: space.sm, marginTop: space.xs }}>
      <Text style={[type.small, { color: c.textMuted, width: 140 }]}>{label}</Text>
      <Text style={[type.small, { color: c.text, flex: 1 }]}>{value}</Text>
    </View>
  );
  const at = (iso: string) => formatKenyaDateTime(iso, language);

  return (
    <Screen>
      <Text style={[type.body, { color: c.textSoft, marginBottom: space.lg }]}>{t.safety.sharedBy(trip.sharer_name, trip.sharer_role)}</Text>
      <Card>
        <Text style={[type.caption, { color: trip.status === "in_progress" ? c.success : c.textMuted }]}>{t.safety.statuses[trip.status]}</Text>
        <Text accessibilityRole="header" style={[type.heading, { color: c.text, marginTop: space.xs }]}>
          {trip.pickup_name && trip.dropoff_name ? `${trip.pickup_name} → ${trip.dropoff_name}` : `${trip.origin_name} → ${trip.destination_name}`}
        </Text>
        {line(t.safety.departs, at(trip.pickup_eta ?? trip.departs_at))}
        {line(t.safety.arrives, at(trip.dropoff_eta ?? trip.arrives_at))}
        {trip.started_at ? line(t.safety.started, at(trip.started_at)) : null}
        {trip.completed_at ? line(t.safety.finished, at(trip.completed_at)) : null}
      </Card>
      <Card style={{ marginTop: space.md }}>
        <Text style={[type.caption, { color: c.textMuted }]}>{t.travel.driver}</Text>
        <Text style={[type.subheading, { color: c.text, marginTop: space.xs }]}>{trip.driver_name}</Text>
        <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>
          {trip.plate ? `${trip.vehicle} · ${displayPlate(trip.plate)}` : trip.vehicle}
        </Text>
      </Card>
    </Screen>
  );
}
