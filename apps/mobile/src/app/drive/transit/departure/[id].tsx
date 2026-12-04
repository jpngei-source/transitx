import { useCallback, useEffect, useState } from "react";
import { Linking, Text, View } from "react-native";
import { useFocusEffect, useLocalSearchParams } from "expo-router";
import { Button, Card, EmptyState, Field, Loading, Notice, Screen, SectionTitle } from "../../../../components/ui";
import { useAuth } from "../../../../auth/AuthProvider";
import { useI18n } from "../../../../i18n";
import { supabase, uniqueTopic } from "../../../../lib/supabase";
import { displayPlate, formatKenyaDateTime, formatMoney } from "../../../../lib/rides";
import { kenyaTime, type ManifestRow, type MyDeparture } from "../../../../lib/transit";
import { space, type, useColors } from "../../../../theme/tokens";

// One departure for the crew: who is booked and where they board, checking them in, marking the
// vehicle as left and arrived, and cancelling (which refunds every passenger's fee).
export default function TransitDeparture() {
  const c = useColors();
  const { t, language } = useI18n();
  const { session } = useAuth();
  const { id } = useLocalSearchParams<{ id: string }>();
  const [d, setD] = useState<MyDeparture | null>(null);
  const [rows, setRows] = useState<ManifestRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState("");

  const load = useCallback(async () => {
    if (!supabase || !session || !id) return;
    const [deps, m] = await Promise.all([supabase.rpc("my_transit_departures"), supabase.rpc("transit_manifest", { p_departure: id })]);
    const dep = (deps.data as MyDeparture[] | null)?.find((x) => x.departure_id === id);
    if (deps.error || m.error || !dep) return setFailed(true);
    setFailed(false);
    setD(dep);
    setRows((m.data as ManifestRow[]).map((r) => ({ ...r, total_minor: Number(r.total_minor) })));
  }, [session, id]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));
  useEffect(() => {
    if (!supabase || !id) return;
    const client = supabase;
    const channel = client.channel(uniqueTopic(`transit-departure-${id}`))
      .on("postgres_changes", { event: "*", schema: "public", table: "transit_bookings", filter: `departure_id=eq.${id}` }, () => void load())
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
  if (!d || !rows) return <Loading />;
  const s = t.transit;

  const run = async (key: string, fn: () => PromiseLike<{ error: { message: string } | null }>) => {
    setBusy(key);
    setFailure(null);
    const { error } = await fn();
    setBusy(null);
    if (error) setFailure(error.message || t.common.error);
    await load();
    return !error;
  };
  const now = Date.now();
  const leavesSoon = Date.parse(d.departs_at) - now <= 30 * 60_000;

  return (
    <Screen>
      <Card>
        <Text accessibilityRole="header" style={[type.heading, { color: c.text }]}>{s.routeLabel(d.route_number, d.route_name)}</Text>
        <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>
          {s.departureLine(formatKenyaDateTime(d.departs_at, language), d.passengers, d.seats_offered)}
        </Text>
        <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>{`${s.departureStatuses[d.status]} · ${d.vehicle} · ${displayPlate(d.plate)}`}</Text>
      </Card>

      {failure ? <View style={{ marginTop: space.md }}><Notice tone="danger">{failure}</Notice></View> : null}

      <SectionTitle>{s.manifestTitle}</SectionTitle>
      {rows.length === 0 ? <EmptyState icon="people-outline" title={s.noPassengers} hint={s.noDeparturesHint} /> : null}
      {rows.map((r) => {
        const cancelled = r.status === "cancelled_by_passenger" || r.status === "cancelled_by_operator";
        const checkIn = r.status === "confirmed" && Date.parse(r.board_at) - now <= 60 * 60_000;
        return (
          <Card key={r.booking_id} style={{ marginBottom: space.md, opacity: cancelled ? 0.6 : 1 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
              <Text style={[type.subheading, { color: c.text, flex: 1 }]}>{r.passenger_name}</Text>
              <Text style={[type.subheading, { color: c.brand, letterSpacing: 1 }]}>{r.reference}</Text>
            </View>
            <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>
              {`${kenyaTime(r.board_at)} · ${s.passengerLine(t.drive.seatsCount(r.seats), r.from_name, r.to_name)} · ${formatMoney(r.total_minor)}`}
            </Text>
            <Text style={[type.small, { color: cancelled ? c.textMuted : c.success, marginTop: space.xs, fontWeight: "600" }]}>{s.statuses[r.status]}</Text>
            {checkIn ? (
              <View style={{ flexDirection: "row", gap: space.sm, marginTop: space.md }}>
                <View style={{ flex: 1 }}>
                  <Button label={s.boarded} loading={busy === `b-${r.booking_id}`}
                    onPress={() => void run(`b-${r.booking_id}`, () => supabase!.rpc("mark_transit_booking", { p_booking: r.booking_id, p_to: "boarded" }))} />
                </View>
                {Date.parse(r.board_at) <= now ? (
                  <View style={{ flex: 1 }}>
                    <Button variant="secondary" label={s.noShow} loading={busy === `n-${r.booking_id}`}
                      onPress={() => void run(`n-${r.booking_id}`, () => supabase!.rpc("mark_transit_booking", { p_booking: r.booking_id, p_to: "no_show" }))} />
                  </View>
                ) : null}
              </View>
            ) : null}
            {r.passenger_phone && !cancelled ? (
              <Button variant="quiet" label={t.cargo.call(r.passenger_name)}
                onPress={() => void Linking.openURL(`tel:+${r.passenger_phone!.replace(/^\+/, "")}`)} />
            ) : null}
          </Card>
        );
      })}

      {d.status === "scheduled" && leavesSoon ? (
        <Button label={s.markLeft} loading={busy === "left"}
          onPress={() => void run("left", () => supabase!.rpc("advance_transit_departure", { p_departure: d.departure_id, p_to: "departed" }))} />
      ) : null}
      {(d.status === "departed" || (d.status === "scheduled" && Date.parse(d.departs_at) <= now)) ? (
        <View style={{ marginTop: space.sm }}>
          <Button variant="secondary" label={s.markArrived} loading={busy === "done"}
            onPress={() => void run("done", () => supabase!.rpc("advance_transit_departure", { p_departure: d.departure_id, p_to: "completed" }))} />
        </View>
      ) : null}

      {d.status === "scheduled" ? (
        cancelling ? (
          <Card style={{ marginTop: space.lg }}>
            <Text style={[type.small, { color: c.textSoft, marginBottom: space.md }]}>{s.cancelDepartureHelp}</Text>
            <Field label={s.cancelDepartureReason} value={reason} onChangeText={setReason} maxLength={300} />
            <Button variant="danger" label={s.cancelDeparture} loading={busy === "cancel"} disabled={reason.trim().length < 3}
              onPress={() => void run("cancel", () => supabase!.rpc("cancel_transit_departure", { p_departure: d.departure_id, p_reason: reason.trim() }))
                .then((ok) => { if (ok) setCancelling(false); })} />
            <Button variant="quiet" label={t.quotes.back} onPress={() => setCancelling(false)} />
          </Card>
        ) : (
          <View style={{ marginTop: space.lg }}>
            <Button variant="quiet" label={s.cancelDeparture} onPress={() => setCancelling(true)} />
          </View>
        )
      ) : null}
    </Screen>
  );
}
