import { useState } from "react";
import { Text, TextInput, View } from "react-native";
import { router } from "expo-router";
import { Button, Card, Notice, SectionTitle } from "./ui";
import { useI18n } from "../i18n";
import { supabase } from "../lib/supabase";
import { formatDistance, formatMoney } from "../lib/rides";
import { minutes } from "../lib/ondemand";
import { countdown, priceToMinor, type OpenQuoteRequest } from "../lib/quotes";
import { feeProblem, type FeeProblem } from "../lib/wallet";
import { isRestricted } from "../lib/fees";
import { CLASS_ART, VehicleArt } from "./VehicleArt";
import { radius, space, type, useColors } from "../theme/tokens";

// Passengers nearby asking for prices. The driver sends a price (suggested from their own rates),
// answers the passenger's counter-offer, or accepts it. Accepting is the link-up: the fee is charged then.
export function DriverQuotes({ items, onChanged }: { items: OpenQuoteRequest[]; onChanged: () => Promise<void> | void }) {
  const c = useColors();
  const { t } = useI18n();
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ id: string; text: string } | null>(null);
  const [feeIssue, setFeeIssue] = useState<{ id: string; problem: Exclude<FeeProblem, null> } | null>(null);

  if (items.length === 0) return null;

  const run = async (id: string, fn: () => PromiseLike<{ data?: unknown; error: { message: string; hint?: string } | null }>) => {
    setBusy(id);
    setFailure(null);
    setFeeIssue(null);
    const { data, error } = await fn();
    setBusy(null);
    if (error) {
      const problem = feeProblem(error);
      if (problem) setFeeIssue({ id, problem });
      else setFailure({ id, text: error.message || t.common.error });
      await onChanged();
      return null;
    }
    await onChanged();
    return data ?? true;
  };

  return (
    <>
      <SectionTitle>{t.quotes.driverTitle}</SectionTitle>
      {items.map((r) => {
        const suggested = Number(r.suggested_minor);
        const typed = prices[r.request_id] ?? "";
        const minor = typed ? priceToMinor(typed) : suggested;
        const fee = Number(r.fee_minor);
        const quoted = !!r.my_quote_id;
        const passengerTurn = r.last_offer_by === "driver";
        const current = formatMoney(Number(r.amount_minor ?? 0), r.currency);
        const send = () => run(r.request_id, () => supabase!.rpc("send_quote", { p_request: r.request_id, p_amount_minor: minor, p_note: null }));
        const counter = () => run(r.request_id, () => supabase!.rpc("counter_offer", { p_quote: r.my_quote_id, p_amount_minor: minor, p_note: null }));
        const accept = async (payBoth = false) => {
          const ride = await run(r.request_id, () => supabase!.rpc("accept_offer", { p_quote: r.my_quote_id, p_pay_both: payBoth }));
          if (typeof ride === "string") router.push({ pathname: "/ride/[id]", params: { id: ride } });
        };
        return (
          <Card key={r.request_id} style={{ marginBottom: space.md }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
              <VehicleArt kind={CLASS_ART[r.vehicle_class]} width={44} />
              <Text style={[type.subheading, { color: c.text, flex: 1 }]}>{`${r.pickup_name} → ${r.dropoff_name}`}</Text>
            </View>
            <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>
              {`${t.ondemand.trip(formatDistance(r.distance_m), minutes(r.duration_s))} · ${t.ondemand.pickupAway(formatDistance(r.pickup_distance_m))} · ${r.passenger_name}${r.passenger_rating ? ` ${t.ondemand.passengerRating(r.passenger_rating)}` : ""}`}
            </Text>
            {r.pickup_note ? <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>{t.ondemand.note(r.pickup_note)}</Text> : null}
            <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>
              {`${t.quotes.endsIn(countdown(r.expires_at))} · ${t.quotes.quickPrice(formatMoney(Number(r.guide_fare_minor), r.currency))}`}
            </Text>
            {fee > 0 ? (
              <Text style={[type.small, { color: r.passenger_fee_ready ? c.textMuted : c.warning, marginTop: space.xs }]}>
                {`${t.wallet.feeOnAccept(formatMoney(fee, r.currency))}${r.passenger_fee_ready ? "" : ` · ${t.wallet.passengerShort}`}`}
              </Text>
            ) : null}

            {quoted ? (
              <View style={{ marginTop: space.md, padding: space.sm, borderRadius: radius.md, backgroundColor: c.surface }}>
                <Text style={[type.small, { color: c.textSoft }]}>
                  {passengerTurn ? t.quotes.youOffered(current) : t.quotes.passengerOffered(r.passenger_name, current)}
                </Text>
              </View>
            ) : null}

            {feeIssue?.id === r.request_id ? (
              <View style={{ marginTop: space.md }}>
                <Notice tone="warning">
                  {feeIssue.problem === "own_short" ? t.wallet.ownShort(formatMoney(fee, r.currency)) : t.wallet.otherShort(formatMoney(fee, r.currency))}
                </Notice>
                {feeIssue.problem === "own_short" ? (
                  <Button label={t.wallet.openWallet} onPress={() => router.push("/wallet")} />
                ) : (
                  <Button label={t.wallet.payBoth(formatMoney(2 * fee, r.currency))} loading={busy === r.request_id} onPress={() => void accept(true)} />
                )}
              </View>
            ) : null}
            {failure?.id === r.request_id ? <View style={{ marginTop: space.md }}><Notice tone="danger">{failure.text}</Notice></View> : null}
            {failure?.id === r.request_id && isRestricted(failure.text) ? (
              <Button variant="quiet" label={t.standing.seeStanding} onPress={() => router.push("/standing")} />
            ) : null}

            {!quoted || !passengerTurn ? (
              <View style={{ marginTop: space.md, gap: space.sm }}>
                {quoted ? (
                  <Button label={t.quotes.accept(current)} loading={busy === r.request_id} disabled={!!busy} onPress={() => void accept()} />
                ) : null}
                <Text style={[type.small, { color: c.textSoft, fontWeight: "600" }]}>
                  {quoted ? t.quotes.yourCounter : t.quotes.yourQuote}
                </Text>
                <TextInput accessibilityLabel={quoted ? t.quotes.yourCounter : t.quotes.yourQuote} keyboardType="number-pad"
                  value={typed} onChangeText={(v) => setPrices((p) => ({ ...p, [r.request_id]: v }))}
                  placeholder={String(suggested / 100)} placeholderTextColor={c.textMuted}
                  style={[type.body, { color: c.text, borderWidth: 1, borderColor: minor == null ? c.danger : c.border, borderRadius: radius.md, padding: space.md, backgroundColor: c.surface }]} />
                {!quoted ? <Text style={[type.small, { color: c.textMuted }]}>{t.quotes.suggested(formatMoney(suggested, r.currency))}</Text> : null}
                <Button variant={quoted ? "secondary" : "primary"}
                  label={quoted ? t.quotes.sendCounter(minor ? formatMoney(minor, r.currency) : "") : t.quotes.sendQuote(minor ? formatMoney(minor, r.currency) : "")}
                  loading={busy === r.request_id && !feeIssue} disabled={!!busy || minor == null || (quoted && !typed)}
                  onPress={() => void (quoted ? counter() : send())} />
              </View>
            ) : null}

            {quoted ? (
              <View style={{ flexDirection: "row", gap: space.sm, marginTop: space.sm }}>
                <View style={{ flex: 1 }}>
                  <Button variant="quiet" label={t.quotes.chat}
                    onPress={() => router.push({ pathname: "/quote-chat/[quote]", params: { quote: r.my_quote_id!, name: r.passenger_name } })} />
                </View>
                <View style={{ flex: 1 }}>
                  <Button variant="quiet" label={t.quotes.withdraw} disabled={!!busy}
                    onPress={() => void run(r.request_id, () => supabase!.rpc("withdraw_quote", { p_quote: r.my_quote_id }))} />
                </View>
              </View>
            ) : null}
          </Card>
        );
      })}
    </>
  );
}
