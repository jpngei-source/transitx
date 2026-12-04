import { useCallback, useEffect, useState } from "react";
import { Linking, Text, View } from "react-native";
import { useFocusEffect, useLocalSearchParams } from "expo-router";
import { Button, Card, Field, Loading, Notice, Screen } from "../../../components/ui";
import { useAuth } from "../../../auth/AuthProvider";
import { useI18n } from "../../../i18n";
import { supabase, uniqueTopic } from "../../../lib/supabase";
import { displayPlate, formatKenyaDateTime, formatMoney } from "../../../lib/rides";
import { displayKenyanPhone } from "../../../lib/phone";
import type { Ticket } from "../../../lib/transit";
import { radius, space, type, useColors } from "../../../theme/tokens";

const dial = (phone: string) => void Linking.openURL(`tel:+${phone.replace(/^\+/, "")}`);

// A matatu or bus ticket: the boarding reference, where and when to board, the fare to pay the crew,
// the vehicle and plate, numbers to call, and cancelling before boarding time.
export default function TransitTicket() {
  const c = useColors();
  const { t, language } = useI18n();
  const { session } = useAuth();
  const { id } = useLocalSearchParams<{ id: string }>();
  const [k, setK] = useState<Ticket | null>(null);
  const [failed, setFailed] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!supabase || !session || !id) return;
    const { data, error } = await supabase.rpc("transit_ticket", { p_booking: id });
    const row = (data as Ticket[] | null)?.[0];
    if (error || !row) return setFailed(true);
    setFailed(false);
    setK({ ...row, fare_minor: Number(row.fare_minor), total_minor: Number(row.total_minor), fee_minor: Number(row.fee_minor) });
  }, [session, id]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));
  useEffect(() => {
    if (!supabase || !id) return;
    const client = supabase;
    const channel = client.channel(uniqueTopic(`transit-ticket-${id}`))
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "transit_bookings", filter: `id=eq.${id}` }, () => void load())
      .subscribe();
    return () => { void client.removeChannel(channel); };
  }, [id, load]);

  if (!session) return <Screen><Notice>{t.common.signInRequired}</Notice></Screen>;
  if (failed) {
    return (
      <Screen>
        <Notice tone="danger">{t.common.error}</Notice>
        <Button label={t.common.retry} onPress={() => void load()} />
      </Screen>
    );
  }
  if (!k) return <Loading />;

  const s = t.transit;
  const live = k.status === "confirmed" || k.status === "boarded";
  const cancel = async () => {
    setBusy(true);
    setFailure(null);
    const { error } = await supabase!.rpc("cancel_transit_booking", { p_booking: k.booking_id, p_reason: reason.trim() || null });
    setBusy(false);
    if (error) return setFailure(error.message || t.common.error);
    setCancelling(false);
    await load();
  };

  return (
    <Screen>
      <Card>
        <Text style={[type.small, { color: c.textSoft, fontWeight: "600" }]}>{live ? s.reference : s.statuses[k.status]}</Text>
        <View style={{ alignSelf: "flex-start", marginTop: space.sm, paddingVertical: space.sm, paddingHorizontal: space.lg,
          borderRadius: radius.md, backgroundColor: live ? c.brandSoft : c.surface }}>
          <Text accessibilityLabel={k.reference.split("").join(" ")}
            style={[type.title, { color: live ? c.brand : c.textMuted, letterSpacing: 4, textDecorationLine: live ? "none" : "line-through" }]}>
            {k.reference}
          </Text>
        </View>
        <Text style={[type.small, { color: live ? c.success : c.textMuted, fontWeight: "700", marginTop: space.sm }]}>{s.statuses[k.status]}</Text>
      </Card>

      <Card style={{ marginTop: space.md }}>
        <Text accessibilityRole="header" style={[type.heading, { color: c.text }]}>{s.routeLabel(k.route_number, k.route_name)}</Text>
        <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>{`${s.kinds[k.kind]} · ${k.operator_name}`}</Text>
        <Text style={[type.body, { color: c.text, marginTop: space.md }]}>{s.boardAt(k.from_name, formatKenyaDateTime(k.board_at, language))}</Text>
        <Text style={[type.body, { color: c.text, marginTop: space.xs }]}>{s.getOff(k.to_name)}</Text>
        <Text style={[type.small, { color: c.textSoft, marginTop: space.md }]}>{`${k.vehicle} · ${displayPlate(k.plate)}`}</Text>
        {k.note ? <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>{k.note}</Text> : null}
        {k.cancel_reason ? <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>{s.cancelledReason(k.cancel_reason)}</Text> : null}
      </Card>

      {live ? (
        <Card style={{ marginTop: space.md }}>
          <Text style={[type.small, { color: c.textSoft, fontWeight: "600" }]}>{s.fare}</Text>
          <Text style={[type.title, { color: c.text, marginTop: space.xs }]}>{formatMoney(k.total_minor, k.currency)}</Text>
          <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>{s.payCrew(formatMoney(k.total_minor, k.currency), t.drive.seatsCount(k.seats))}</Text>
          {k.crew_phone ? (
            <View style={{ marginTop: space.md }}>
              <Text style={[type.small, { color: c.textMuted }]}>{displayKenyanPhone(k.crew_phone)}</Text>
              <Button variant="secondary" label={s.callCrew} onPress={() => dial(k.crew_phone!)} />
            </View>
          ) : null}
          {k.operator_phone ? (
            <View style={{ marginTop: space.sm }}>
              <Text style={[type.small, { color: c.textMuted }]}>{displayKenyanPhone(k.operator_phone)}</Text>
              <Button variant="quiet" label={s.callOperator} onPress={() => dial(k.operator_phone!)} />
            </View>
          ) : null}
        </Card>
      ) : null}

      {failure ? <View style={{ marginTop: space.md }}><Notice tone="danger">{failure}</Notice></View> : null}

      {k.can_cancel ? (
        cancelling ? (
          <Card style={{ marginTop: space.lg }}>
            <Text style={[type.small, { color: c.textSoft, marginBottom: space.md }]}>{s.cancelHelp}</Text>
            <Field label={s.cancelReason} value={reason} onChangeText={setReason} maxLength={300} />
            <Button variant="danger" label={s.cancel} loading={busy} onPress={() => void cancel()} />
            <Button variant="quiet" label={s.keep} onPress={() => setCancelling(false)} />
          </Card>
        ) : (
          <View style={{ marginTop: space.lg }}>
            <Button variant="quiet" label={s.cancel} onPress={() => setCancelling(true)} />
          </View>
        )
      ) : null}
    </Screen>
  );
}
