import { useMemo, useState } from "react";
import { Text, View } from "react-native";
import { Linking } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { NumberStepper } from "../../components/NumberStepper";
import { Button, Card, Notice, Screen } from "../../components/ui";
import { useAuth } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import { supabase } from "../../lib/supabase";
import { formatKenyaDateTime, formatMoney, newRequestKey } from "../../lib/rides";
import { feeProblem, isRestricted, type FeeProblem } from "../../lib/fees";
import { siteName, type Departure } from "../../lib/transit";
import { space, type, useColors } from "../../theme/tokens";

// Book seats on one departure at the operator's fare. Booking charges the Sojona fee to both sides.
export default function BookTransit() {
  const c = useColors();
  const { t, language } = useI18n();
  const { session } = useAuth();
  const params = useLocalSearchParams<{ departure: string; from: string; to: string; seats?: string; data: string }>();
  const d = useMemo(() => {
    try { return JSON.parse(params.data ?? "") as Departure; } catch { return null; }
  }, [params.data]);
  const [seats, setSeats] = useState(() => Math.max(1, Math.min(4, Number(params.seats) || 1)));
  const [busy, setBusy] = useState(false);
  const [opening, setOpening] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [problem, setProblem] = useState<FeeProblem>(null);
  // One key per visit to this screen, so a retry after a dropped connection can't book twice.
  const [key] = useState(() => newRequestKey());

  if (!session) return <Screen><Notice>{t.common.signInRequired}</Notice></Screen>;
  if (!d || !params.departure) return <Screen><Notice tone="danger">{t.common.error}</Notice></Screen>;

  const s = t.transit;
  const money = (m: number) => formatMoney(m, d.currency);
  const total = d.fare_minor * seats;
  const operatorShort = d.fee_minor > 0 && !d.operator_fee_ready;

  // The operator's own booking site: Sojona charges the operator, never the passenger, and opens it.
  const openSite = async () => {
    setOpening(true);
    setFailure(null);
    const { data, error } = await supabase!.rpc("open_transit_booking_link", { p_route: d.route_id });
    setOpening(false);
    if (error) return setFailure(error.message || t.common.error);
    await Linking.openURL(data as string).catch(() => setFailure(t.common.error));
  };

  const book = async (payBoth: boolean) => {
    setBusy(true);
    setFailure(null);
    setProblem(null);
    const { data, error } = await supabase!.rpc("book_transit", {
      p_departure: params.departure, p_from: Number(params.from), p_to: Number(params.to), p_seats: seats,
      p_pay_both: payBoth, p_idempotency_key: key,
    });
    setBusy(false);
    if (error) {
      const p = feeProblem(error);
      if (p) return setProblem(p);
      return setFailure(error.message || t.common.error);
    }
    router.replace({ pathname: "/transit/ticket/[id]", params: { id: data as string } });
  };

  return (
    <Screen>
      <Card>
        <Text accessibilityRole="header" style={[type.heading, { color: c.text }]}>{s.routeLabel(d.number, d.route_name)}</Text>
        <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>
          {[s.kinds[d.kind], d.operator_name, d.vehicle].filter(Boolean).join(" · ")}
        </Text>
        <Text style={[type.body, { color: c.text, marginTop: space.md }]}>{s.boardAt(d.from_name, formatKenyaDateTime(d.board_at, language))}</Text>
        <Text style={[type.body, { color: c.text, marginTop: space.xs }]}>{s.getOff(d.to_name)}</Text>
        {d.note ? <Text style={[type.small, { color: c.textSoft, marginTop: space.sm }]}>{d.note}</Text> : null}
      </Card>

      <View style={{ height: space.lg }} />
      <NumberStepper label={s.seats} value={Math.min(seats, Math.max(1, Math.min(4, d.seats_left)))} onChange={setSeats} min={1}
        max={Math.max(1, Math.min(4, d.seats_left))} decreaseLabel={t.travel.fewerSeats} increaseLabel={t.travel.moreSeats} />

      <Card>
        <Text style={[type.small, { color: c.textSoft, fontWeight: "600" }]}>{s.fare}</Text>
        <Text style={[type.title, { color: c.text, marginTop: space.xs }]}>{money(total)}</Text>
        <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>{`${s.perSeat(money(d.fare_minor))} · ${t.drive.seatsCount(seats)}`}</Text>
        <Text style={[type.small, { color: c.textSoft, marginTop: space.md }]}>{d.fee_minor > 0 ? s.feeNow(money(d.fee_minor)) : s.noFee}</Text>
      </Card>

      <View style={{ height: space.lg }} />
      {operatorShort || problem === "other_short" ? <Notice tone="warning">{s.operatorShort(money(d.fee_minor))}</Notice> : null}
      {problem === "own_short" ? (
        <>
          <Notice tone="warning">{t.wallet.ownShort(money(operatorShort ? 2 * d.fee_minor : d.fee_minor))}</Notice>
          <Button variant="secondary" label={t.wallet.openWallet} onPress={() => router.push("/wallet")} />
          <View style={{ height: space.sm }} />
        </>
      ) : null}
      {failure ? <Notice tone="danger">{failure}</Notice> : null}
      {failure && isRestricted(failure) ? <Button variant="quiet" label={t.standing.seeStanding} onPress={() => router.push("/standing")} /> : null}
      {operatorShort || problem === "other_short" ? (
        <Button label={s.payBoth(money(2 * d.fee_minor))} loading={busy} onPress={() => void book(true)} />
      ) : (
        <Button label={s.book(money(total))} loading={busy} onPress={() => void book(false)} />
      )}
      {d.booking_url ? (
        <View style={{ marginTop: space.lg }}>
          <Text style={[type.small, { color: c.textMuted, marginBottom: space.sm }]}>{s.siteHint(d.operator_name, siteName(d.booking_url))}</Text>
          <Button variant="secondary" label={s.bookOnSite(siteName(d.booking_url))} loading={opening} onPress={() => void openSite()} />
        </View>
      ) : null}
    </Screen>
  );
}
