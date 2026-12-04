import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import { Button, Card, EmptyState, Field, Loading, Notice, Screen } from "../../components/ui";
import { useAuth } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import type { VehicleClass } from "../../i18n/en";
import { supabase } from "../../lib/supabase";
import { GOODS_VEHICLES } from "../../lib/cargo";
import { space, type, useColors } from "../../theme/tokens";

type Rate = {
  vehicle_class: VehicleClass; base_minor: number; per_km_minor: number; minimum_minor: number;
  waiting_per_min_minor: number; night_percent: number; special_note: string | null;
};
type Draft = { base: string; perKm: string; minimum: string; waiting: string; night: string; note: string };

const classOf = (category: string): VehicleClass => (category === "motorbike" || category === "tuktuk" ? category : "car");
const toMinor = (text: string) => {
  const n = Number(text.replace(/,/g, "").trim());
  return text.trim() !== "" && Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
};
const blank: Draft = { base: "", perKm: "", minimum: "", waiting: "0", night: "0", note: "" };

// The driver's own prices, one set per vehicle type. Quotes are worked out from these; the driver can
// still change the price on each quote before sending it.
export default function Rates() {
  const c = useColors();
  const { t } = useI18n();
  const { session } = useAuth();
  const [classes, setClasses] = useState<VehicleClass[] | null>(null);
  const [drafts, setDrafts] = useState<Partial<Record<VehicleClass, Draft>>>({});
  const [busy, setBusy] = useState<VehicleClass | null>(null);
  const [message, setMessage] = useState<{ cls: VehicleClass; tone: "info" | "danger"; text: string } | null>(null);

  const load = useCallback(async () => {
    if (!supabase || !session) return;
    const [v, r] = await Promise.all([
      supabase.from("vehicles").select("category").eq("owner_id", session.user.id).eq("active", true),
      supabase.from("driver_rates").select("vehicle_class, base_minor, per_km_minor, minimum_minor, waiting_per_min_minor, night_percent, special_note")
        .eq("driver_id", session.user.id),
    ]);
    // Lorries and trucks carry goods only; their rates are on the Cargo screen.
    const list = [...new Set(((v.data ?? []) as { category: string }[])
      .filter((x) => !(GOODS_VEHICLES as readonly string[]).includes(x.category)).map((x) => classOf(x.category)))];
    setClasses(list);
    const saved = (r.data ?? []) as Rate[];
    setDrafts(Object.fromEntries(list.map((cls) => {
      const s = saved.find((x) => x.vehicle_class === cls);
      return [cls, s ? {
        base: String(s.base_minor / 100), perKm: String(s.per_km_minor / 100), minimum: String(s.minimum_minor / 100),
        waiting: String(s.waiting_per_min_minor / 100), night: String(s.night_percent), note: s.special_note ?? "",
      } : blank];
    })));
  }, [session]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  if (!session) return <Screen><Notice>{t.common.signInRequired}</Notice></Screen>;
  if (!classes) return <Loading />;
  if (classes.length === 0) {
    return (
      <Screen>
        <EmptyState icon="car-outline" title={t.ondemand.noVehicle} hint={t.quotes.ratesIntro} />
        <Button label={t.drive.addVehicle} onPress={() => router.push("/drive/vehicles")} />
      </Screen>
    );
  }

  const save = async (cls: VehicleClass) => {
    const d = drafts[cls] ?? blank;
    const [base, perKm, minimum, waiting] = [d.base, d.perKm, d.minimum, d.waiting].map(toMinor);
    const night = Number(d.night);
    if (base == null || perKm == null || minimum == null || waiting == null || !Number.isInteger(night) || night < 0 || night > 100) {
      return setMessage({ cls, tone: "danger", text: t.quotes.ratesInvalid });
    }
    setBusy(cls);
    const { error } = await supabase!.rpc("set_my_rates", {
      p_class: cls, p_base_minor: base, p_per_km_minor: perKm, p_minimum_minor: minimum,
      p_waiting_per_min_minor: waiting, p_night_percent: night, p_special_note: d.note.trim() || null,
    });
    setBusy(null);
    setMessage(error ? { cls, tone: "danger", text: error.message || t.common.error } : { cls, tone: "info", text: t.quotes.ratesSaved });
  };

  const edit = (cls: VehicleClass, patch: Partial<Draft>) => setDrafts((all) => ({ ...all, [cls]: { ...(all[cls] ?? blank), ...patch } }));

  return (
    <Screen>
      <Text style={[type.body, { color: c.textSoft, marginBottom: space.lg }]}>{t.quotes.ratesIntro}</Text>
      {classes.map((cls) => {
        const d = drafts[cls] ?? blank;
        return (
          <Card key={cls} style={{ marginBottom: space.lg }}>
            <Text style={[type.heading, { color: c.text, marginBottom: space.md }]}>{t.ondemand.classes[cls]}</Text>
            <View style={{ flexDirection: "row", gap: space.md }}>
              <View style={{ flex: 1 }}><Field label={t.quotes.base} keyboardType="decimal-pad" value={d.base} onChangeText={(v) => edit(cls, { base: v })} /></View>
              <View style={{ flex: 1 }}><Field label={t.quotes.perKm} keyboardType="decimal-pad" value={d.perKm} onChangeText={(v) => edit(cls, { perKm: v })} /></View>
            </View>
            <View style={{ flexDirection: "row", gap: space.md }}>
              <View style={{ flex: 1 }}><Field label={t.quotes.minimum} keyboardType="decimal-pad" value={d.minimum} onChangeText={(v) => edit(cls, { minimum: v })} /></View>
              <View style={{ flex: 1 }}><Field label={t.quotes.waitingRate} keyboardType="decimal-pad" value={d.waiting} onChangeText={(v) => edit(cls, { waiting: v })} /></View>
            </View>
            <Field label={t.quotes.night} keyboardType="number-pad" value={d.night} onChangeText={(v) => edit(cls, { night: v })} />
            <Field label={t.quotes.special} help={t.quotes.specialHelp} value={d.note} maxLength={200} onChangeText={(v) => edit(cls, { note: v })} />
            {message?.cls === cls ? <Notice tone={message.tone}>{message.text}</Notice> : null}
            <Button label={t.quotes.saveRates} loading={busy === cls} onPress={() => void save(cls)} />
          </Card>
        );
      })}
    </Screen>
  );
}
