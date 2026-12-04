import { useCallback, useEffect, useState } from "react";
import { Text, TextInput, View } from "react-native";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { Button, Card, EmptyState, Loading, Notice, Screen, SectionTitle, TrustBadgeChip } from "../../components/ui";
import { useAuth, type TrustBadge } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import { supabase } from "../../lib/supabase";
import { formatDistance, formatKenyaDateTime, formatMoney } from "../../lib/rides";
import { priceToMinor } from "../../lib/quotes";
import { feeProblem, useWallet, type FeeProblem } from "../../lib/wallet";
import { hoursLeft, type CargoRequestRow } from "../../lib/cargo";
import { radius, space, type, useColors } from "../../theme/tokens";

// One cargo request: compare transporters' prices, offer another price, chat, or accept one.
export default function CargoRequest() {
  const c = useColors();
  const { t, language } = useI18n();
  const { session } = useAuth();
  const { wallet } = useWallet(session?.user.id ?? null);
  const { id } = useLocalSearchParams<{ id: string }>();
  const [rows, setRows] = useState<CargoRequestRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [offering, setOffering] = useState<string | null>(null);
  const [price, setPrice] = useState("");
  const [feeIssue, setFeeIssue] = useState<{ quote: string; problem: Exclude<FeeProblem, null> } | null>(null);

  const load = useCallback(async () => {
    if (!supabase || !session || !id) return;
    const { data, error } = await supabase.rpc("cargo_request_details", { p_request: id });
    if (error || !data || (data as CargoRequestRow[]).length === 0) return setFailed(true);
    setFailed(false);
    const list = (data as CargoRequestRow[]).map((r) => ({ ...r,
      amount_minor: r.amount_minor == null ? null : Number(r.amount_minor),
      per_km_minor: r.per_km_minor == null ? null : Number(r.per_km_minor),
      per_tonne_minor: r.per_tonne_minor == null ? null : Number(r.per_tonne_minor),
      suggested_minor: r.suggested_minor == null ? null : Number(r.suggested_minor) }));
    setRows(list);
    if (list[0].status === "agreed" && list[0].job_id) router.replace({ pathname: "/cargo/job/[id]", params: { id: list[0].job_id } });
  }, [session, id]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));
  // New prices arrive over minutes or hours; check every 15 seconds while the screen is open.
  useEffect(() => {
    const poll = setInterval(() => void load(), 15000);
    return () => clearInterval(poll);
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

  const s = t.cargo;
  const req = rows[0];
  const quotes = rows.filter((r) => r.quote_id && r.quote_status === "open");
  const fee = wallet?.fees_enabled ? wallet.fees.cargo ?? 0 : 0;
  const ended = req.status === "expired" || req.status === "cancelled";
  const money = (m: number) => formatMoney(m, req.currency);
  const dims = [req.length_cm, req.width_cm, req.height_cm].every((d) => d != null) ? `${req.length_cm}×${req.width_cm}×${req.height_cm} cm` : null;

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

  const accept = (q: CargoRequestRow, payBoth = false) =>
    run(q.quote_id!, () => supabase!.rpc("accept_cargo_offer", { p_quote: q.quote_id, p_pay_both: payBoth }));

  const offer = async (q: CargoRequestRow) => {
    const minor = priceToMinor(price);
    if (minor == null) return setFailure(t.quotes.badPrice);
    const ok = await run(q.quote_id!, () => supabase!.rpc("cargo_counter_offer", { p_quote: q.quote_id, p_amount_minor: minor, p_note: null }));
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
          {[s.types[req.cargo_type], s.tonnes(req.weight_kg), dims, `≈ ${formatDistance(req.distance_m)}`].filter(Boolean).join(" · ")}
        </Text>
        <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>{req.description}</Text>
        <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>
          {[s.readyAt(formatKenyaDateTime(req.ready_at, language)), req.needs_loading ? s.loading : null]
            .filter(Boolean).join(" · ")}
        </Text>
        {req.status === "open" ? (
          <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>{t.quotes.endsIn(hoursLeft(req.expires_at))}</Text>
        ) : null}
      </Card>

      {ended ? (
        <View style={{ marginTop: space.md }}>
          <Notice tone="warning">{req.status === "expired" ? s.expired : s.cancelled}</Notice>
          <Button label={s.askAgain} onPress={() => router.replace("/cargo/new")} />
        </View>
      ) : null}
      {failure ? <View style={{ marginTop: space.md }}><Notice tone="danger">{failure}</Notice></View> : null}

      {!ended ? (
        <>
          <SectionTitle>{s.prices}</SectionTitle>
          {quotes.length === 0 ? (
            <EmptyState icon="pricetags-outline" title={s.waiting} hint={s.waitingHint} />
          ) : (
            quotes.map((q, i) => {
              const ownTurn = q.last_offer_by === "provider";
              const amount = money(q.amount_minor ?? 0);
              return (
                <Card key={q.quote_id} style={{ marginBottom: space.md, ...(i === 0 && quotes.length > 1 ? { borderColor: c.success } : {}) }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm, flexWrap: "wrap" }}>
                    <Text style={[type.subheading, { color: c.text, flex: 1 }]}>{q.provider_name}</Text>
                    <Text style={[type.heading, { color: c.text }]}>{amount}</Text>
                  </View>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm, marginTop: space.xs, flexWrap: "wrap" }}>
                    {q.provider_badge ? <TrustBadgeChip badge={q.provider_badge as TrustBadge} /> : null}
                    <Text style={[type.small, { color: c.textSoft }]}>
                      {q.provider_rating ? t.safety.rating(q.provider_rating, q.provider_ratings ?? 0) : t.safety.newMember}
                    </Text>
                    {i === 0 && quotes.length > 1 ? <Text style={[type.small, { color: c.success, fontWeight: "600" }]}>{t.quotes.lowest}</Text> : null}
                    {q.on_the_way ? <Text style={[type.small, { color: c.brand, fontWeight: "600" }]}>{s.onTheWay}</Text> : null}
                  </View>
                  <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>
                    {[q.vehicle_category ? t.drive.categories[q.vehicle_category as keyof typeof t.drive.categories] : null,
                      q.vehicle, q.capacity_kg ? s.capacity(s.tonnes(q.capacity_kg)) : null].filter(Boolean).join(" · ")}
                  </Text>
                  {q.per_km_minor != null ? (
                    <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>
                      {s.rates(money(q.per_km_minor), q.per_tonne_minor ? money(q.per_tonne_minor) : null)}
                    </Text>
                  ) : null}
                  {q.special_note ? <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>{s.transporterNote(q.special_note)}</Text> : null}
                  {fee > 0 ? <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>{t.wallet.feeOnAccept(money(fee))}</Text> : null}

                  {feeIssue?.quote === q.quote_id ? (
                    <View style={{ marginTop: space.md }}>
                      <Notice tone="warning">
                        {feeIssue.problem === "own_short" ? t.wallet.ownShort(money(fee)) : s.providerShort(money(fee))}
                      </Notice>
                      {feeIssue.problem === "own_short" ? (
                        <Button label={t.wallet.openWallet} onPress={() => router.push("/wallet")} />
                      ) : (
                        <Button label={t.wallet.payBoth(money(2 * fee))} loading={busy === q.quote_id} onPress={() => void accept(q, true)} />
                      )}
                    </View>
                  ) : null}

                  {!ownTurn ? (
                    <View style={{ marginTop: space.md, padding: space.sm, borderRadius: radius.md, backgroundColor: c.surface }}>
                      <Text style={[type.small, { color: c.textSoft }]}>{t.quotes.waitingForDriver(q.provider_name ?? "", amount)}</Text>
                    </View>
                  ) : offering === q.quote_id ? (
                    <View style={{ marginTop: space.md, gap: space.sm }}>
                      <Text style={[type.small, { color: c.textSoft, fontWeight: "600" }]}>{t.quotes.yourPrice}</Text>
                      <TextInput accessibilityLabel={t.quotes.yourPrice} keyboardType="number-pad" value={price} onChangeText={setPrice}
                        placeholder={String(Math.round((q.amount_minor ?? 0) / 100 * 0.9 / 100) * 100)} placeholderTextColor={c.textMuted}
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
                            onPress={() => void run(`decline-${q.quote_id}`, () => supabase!.rpc("decline_cargo_quote", { p_quote: q.quote_id }))} />
                        </View>
                      </View>
                    </View>
                  )}
                  <View style={{ marginTop: space.sm }}>
                    <Button variant="quiet" label={q.unread_messages ? t.quotes.chatUnread(q.unread_messages) : t.quotes.chat}
                      onPress={() => router.push({ pathname: "/quote-chat/[quote]", params: { quote: q.quote_id!, kind: "cargo", name: q.provider_name ?? "" } })} />
                  </View>
                </Card>
              );
            })
          )}
          <Text style={[type.small, { color: c.textMuted, marginBottom: space.md }]}>{s.howItWorks}</Text>
          <Button variant="quiet" label={t.quotes.cancelRequest} loading={busy === "cancel"}
            onPress={() => void run("cancel", () => supabase!.rpc("cancel_cargo_request", { p_request: req.request_id }))} />
        </>
      ) : null}
    </Screen>
  );
}
