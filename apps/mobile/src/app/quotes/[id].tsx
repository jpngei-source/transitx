import { useCallback, useEffect, useState } from "react";
import { Text, TextInput, View } from "react-native";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { Button, Card, EmptyState, Loading, Notice, Screen, SectionTitle, TrustBadgeChip } from "../../components/ui";
import { useAuth, type TrustBadge } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import { supabase } from "../../lib/supabase";
import { formatDistance, formatMoney } from "../../lib/rides";
import { etaMinutes } from "../../lib/ondemand";
import { countdown, priceToMinor, type QuoteRow } from "../../lib/quotes";
import { feeProblem, useWallet, type FeeProblem } from "../../lib/wallet";
import { radius, space, type, useColors } from "../../theme/tokens";

// The passenger's quotes: compare prices from nearby drivers, offer another price, accept one.
export default function Quotes() {
  const c = useColors();
  const { t } = useI18n();
  const { session } = useAuth();
  const { wallet } = useWallet(session?.user.id ?? null);
  const { id } = useLocalSearchParams<{ id: string }>();
  const [rows, setRows] = useState<QuoteRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [offering, setOffering] = useState<string | null>(null);
  const [price, setPrice] = useState("");
  const [feeIssue, setFeeIssue] = useState<{ quote: string; problem: Exclude<FeeProblem, null> } | null>(null);
  const [, setTick] = useState(0);

  const load = useCallback(async () => {
    if (!supabase || !session || !id) return;
    const { data, error } = await supabase.rpc("quote_request_details", { p_request: id });
    if (error || !data || (data as QuoteRow[]).length === 0) return setFailed(true);
    setFailed(false);
    const list = (data as QuoteRow[]).map((r) => ({ ...r, amount_minor: r.amount_minor == null ? null : Number(r.amount_minor),
      guide_fare_minor: Number(r.guide_fare_minor) }));
    setRows(list);
    if (list[0].status === "agreed" && list[0].ride_id) router.replace({ pathname: "/ride/[id]", params: { id: list[0].ride_id } });
  }, [session, id]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));
  // New quotes and answers arrive every few seconds; the countdown ticks every second.
  useEffect(() => {
    const poll = setInterval(() => void load(), 4000);
    const tick = setInterval(() => setTick((n) => n + 1), 1000);
    return () => { clearInterval(poll); clearInterval(tick); };
  }, [load]);

  if (!session) return <Screen><Notice>{t.common.signInRequired}</Notice></Screen>;
  if (failed) {
    return (
      <Screen>
        <Notice tone="danger">{t.common.error}</Notice>
        <Button label={t.common.retry} onPress={() => void load()} />
      </Screen>
    );
  }
  if (!rows) return <Loading />;

  const req = rows[0];
  const quotes = rows.filter((r) => r.quote_id && r.quote_status === "open");
  const fee = wallet?.fees_enabled ? wallet.fees[req.vehicle_class] ?? 0 : 0;
  const ended = req.status === "expired" || req.status === "cancelled";

  const run = async (key: string, fn: () => PromiseLike<{ error: { message: string; hint?: string } | null }>) => {
    setBusy(key);
    setFailure(null);
    setFeeIssue(null);
    const { error } = await fn();
    setBusy(null);
    if (error) {
      const problem = feeProblem(error);
      if (problem) setFeeIssue({ quote: key, problem });
      else setFailure(error.message || t.common.error);
    }
    await load();
    return !error;
  };

  const accept = (q: QuoteRow, payBoth = false) =>
    run(q.quote_id!, () => supabase!.rpc("accept_offer", { p_quote: q.quote_id, p_pay_both: payBoth }));

  const offer = async (q: QuoteRow) => {
    const minor = priceToMinor(price);
    if (minor == null) return setFailure(t.quotes.badPrice);
    const ok = await run(q.quote_id!, () => supabase!.rpc("counter_offer", { p_quote: q.quote_id, p_amount_minor: minor, p_note: null }));
    if (ok) {
      setOffering(null);
      setPrice("");
    }
  };

  return (
    <Screen>
      <Card>
        <Text accessibilityRole="header" style={[type.heading, { color: c.text }]}>{`${req.pickup_name} → ${req.dropoff_name}`}</Text>
        <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>
          {`${t.ondemand.classes[req.vehicle_class]} · ${formatDistance(req.distance_m)} · ${t.quotes.quickPrice(formatMoney(req.guide_fare_minor, req.currency))}`}
        </Text>
        {req.status === "open" ? (
          <Text accessibilityLiveRegion="polite" style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>
            {t.quotes.endsIn(countdown(req.expires_at))}
          </Text>
        ) : null}
      </Card>

      {ended ? (
        <View style={{ marginTop: space.md }}>
          <Notice tone="warning">{req.status === "expired" ? t.quotes.expired : t.quotes.cancelled}</Notice>
          <Button label={t.quotes.askAgain} onPress={() => router.replace("/ride/request")} />
        </View>
      ) : null}
      {failure ? <View style={{ marginTop: space.md }}><Notice tone="danger">{failure}</Notice></View> : null}

      {!ended ? (
        <>
          <SectionTitle>{t.quotes.title}</SectionTitle>
          {quotes.length === 0 ? (
            <EmptyState icon="pricetags-outline" title={t.quotes.waiting} hint={t.quotes.waitingHint} />
          ) : (
            quotes.map((q, i) => {
              const theirTurn = q.last_offer_by === "passenger";
              const amount = formatMoney(q.amount_minor ?? 0, req.currency);
              return (
                <Card key={q.quote_id} style={{ marginBottom: space.md, ...(i === 0 ? { borderColor: c.success } : {}) }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm, flexWrap: "wrap" }}>
                    <Text style={[type.subheading, { color: c.text, flex: 1 }]}>{q.driver_name}</Text>
                    <Text style={[type.heading, { color: c.text }]}>{amount}</Text>
                  </View>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm, marginTop: space.xs, flexWrap: "wrap" }}>
                    {q.driver_badge ? <TrustBadgeChip badge={q.driver_badge as TrustBadge} /> : null}
                    <Text style={[type.small, { color: c.textSoft }]}>
                      {q.driver_rating ? t.safety.rating(q.driver_rating, q.driver_ratings ?? 0) : t.safety.newMember}
                    </Text>
                    {i === 0 && quotes.length > 1 ? <Text style={[type.small, { color: c.success, fontWeight: "600" }]}>{t.quotes.lowest}</Text> : null}
                  </View>
                  <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>
                    {[q.vehicle, q.driver_distance_m != null ? t.quotes.away(formatDistance(q.driver_distance_m), etaMinutes(q.driver_distance_m)) : null]
                      .filter(Boolean).join(" · ")}
                  </Text>
                  {q.special_note ? <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>{t.quotes.driverNote(q.special_note)}</Text> : null}
                  {fee > 0 ? <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>{t.wallet.feeOnAccept(formatMoney(fee, req.currency))}</Text> : null}

                  {feeIssue?.quote === q.quote_id ? (
                    <View style={{ marginTop: space.md }}>
                      <Notice tone="warning">
                        {feeIssue.problem === "own_short" ? t.wallet.ownShort(formatMoney(fee, req.currency)) : t.quotes.driverShort(formatMoney(fee, req.currency))}
                      </Notice>
                      {feeIssue.problem === "own_short" ? (
                        <Button label={t.wallet.openWallet} onPress={() => router.push("/wallet")} />
                      ) : (
                        <Button label={t.wallet.payBoth(formatMoney(2 * fee, req.currency))} loading={busy === q.quote_id}
                          onPress={() => void accept(q, true)} />
                      )}
                    </View>
                  ) : null}

                  {theirTurn ? (
                    <View style={{ marginTop: space.md, padding: space.sm, borderRadius: radius.md, backgroundColor: c.surface }}>
                      <Text style={[type.small, { color: c.textSoft }]}>{t.quotes.waitingForDriver(q.driver_name ?? "", amount)}</Text>
                    </View>
                  ) : offering === q.quote_id ? (
                    <View style={{ marginTop: space.md, gap: space.sm }}>
                      <Text style={[type.small, { color: c.textSoft, fontWeight: "600" }]}>{t.quotes.yourPrice}</Text>
                      <TextInput accessibilityLabel={t.quotes.yourPrice} keyboardType="number-pad" value={price} onChangeText={setPrice}
                        placeholder={String(Math.round((q.amount_minor ?? 0) / 100 * 0.9 / 10) * 10)} placeholderTextColor={c.textMuted}
                        style={[type.body, { color: c.text, borderWidth: 1, borderColor: c.border, borderRadius: radius.md, padding: space.md, backgroundColor: c.surface }]} />
                      <Text style={[type.small, { color: c.textMuted }]}>{t.quotes.offersLeft(q.my_offers_left ?? 0)}</Text>
                      <Button label={t.quotes.sendOffer} loading={busy === q.quote_id} disabled={!price} onPress={() => void offer(q)} />
                      <Button variant="quiet" label={t.quotes.back} onPress={() => { setOffering(null); setPrice(""); }} />
                    </View>
                  ) : (
                    <View style={{ marginTop: space.md, gap: space.sm }}>
                      <Button label={t.quotes.accept(amount)} loading={busy === q.quote_id} disabled={!!busy} onPress={() => void accept(q)} />
                      <View style={{ flexDirection: "row", gap: space.sm }}>
                        <View style={{ flex: 1 }}>
                          <Button variant="secondary" label={t.quotes.offerPrice} disabled={!!busy || (q.my_offers_left ?? 0) <= 0}
                            onPress={() => { setOffering(q.quote_id); setPrice(""); }} />
                        </View>
                        <View style={{ flex: 1 }}>
                          <Button variant="quiet" label={t.quotes.decline} disabled={!!busy}
                            onPress={() => void run(`decline-${q.quote_id}`, () => supabase!.rpc("decline_quote", { p_quote: q.quote_id }))} />
                        </View>
                      </View>
                    </View>
                  )}
                  <View style={{ marginTop: space.sm }}>
                    <Button variant="quiet" label={q.unread_messages ? t.quotes.chatUnread(q.unread_messages) : t.quotes.chat}
                      onPress={() => router.push({ pathname: "/quote-chat/[quote]", params: { quote: q.quote_id!, name: q.driver_name ?? "" } })} />
                  </View>
                </Card>
              );
            })
          )}
          <Text style={[type.small, { color: c.textMuted, marginBottom: space.md }]}>{t.quotes.howItWorks}</Text>
          <Button variant="quiet" label={t.quotes.cancelRequest} loading={busy === "cancel"}
            onPress={() => void run("cancel", () => supabase!.rpc("cancel_quote_request", { p_request: req.request_id }))} />
        </>
      ) : null}
    </Screen>
  );
}
