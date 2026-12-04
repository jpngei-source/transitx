import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import { Button, Card, ChipGroup, EmptyState, Field, Loading, Notice, Screen, SectionTitle } from "../components/ui";
import { useAuth } from "../auth/AuthProvider";
import { useI18n } from "../i18n";
import { supabase } from "../lib/supabase";
import { formatKenyaDateTime, formatMoney } from "../lib/rides";
import { displayKenyanPhone, toKenyanE164 } from "../lib/phone";
import {
  parseShillings, recheckTopUps, startTopUp, topUpStatus, TopUpError, useWallet, type FeeService, type WalletEntry,
} from "../lib/wallet";
import { space, type, useColors } from "../theme/tokens";

const QUICK_AMOUNTS = [50, 100, 200, 500];
const FEE_ORDER: FeeService[] = ["motorbike", "tuktuk", "car", "ride_share"];

// The wallet: balance, an M-Pesa top-up, what fees cost, and every movement with its reference.
export default function WalletScreen() {
  const c = useColors();
  const { t, language } = useI18n();
  const { session, profile } = useAuth();
  const { wallet, failed, reload } = useWallet(session?.user.id ?? null);
  const [entries, setEntries] = useState<WalletEntry[] | null>(null);
  const [amount, setAmount] = useState<number | null>(100);
  const [custom, setCustom] = useState("");
  const [phone, setPhone] = useState(profile?.phone ? displayKenyanPhone(profile.phone) : "");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "info" | "warning" | "danger"; text: string } | null>(null);
  const checks = useRef(0);

  const loadEntries = useCallback(async () => {
    if (!supabase || !session) return;
    const { data } = await supabase
      .from("wallet_entries")
      .select("id, kind, amount_minor, balance_after, reference, description, created_at")
      .order("created_at", { ascending: false })
      .limit(50);
    if (data) setEntries((data as WalletEntry[]).map((e) => ({ ...e, amount_minor: Number(e.amount_minor), balance_after: Number(e.balance_after) })));
  }, [session]);

  useFocusEffect(useCallback(() => { void reload(); void loadEntries(); }, [reload, loadEntries]));
  useEffect(() => { void loadEntries(); }, [wallet?.balance_minor, loadEntries]);

  // While a top-up waits for the M-Pesa PIN, check its result every few seconds, then ask the server to
  // re-check with Safaricom if the confirmation is slow.
  useEffect(() => {
    if (!pending) return;
    checks.current = 0;
    const timer = setInterval(async () => {
      checks.current += 1;
      if (checks.current === 6 || checks.current === 12) await recheckTopUps();
      const status = await topUpStatus(pending);
      if (status === "succeeded") {
        setPending(null);
        setMessage({ tone: "info", text: t.wallet.credited });
        void reload();
      } else if (status === "failed" || status === "cancelled") {
        setPending(null);
        setMessage({ tone: "warning", text: t.wallet.notPaid });
      } else if (checks.current >= 24) {
        setPending(null);
        setMessage({ tone: "info", text: t.wallet.stillWaiting });
      }
    }, 5000);
    return () => clearInterval(timer);
  }, [pending, reload, t]);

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
        <Button label={t.common.retry} onPress={() => void reload()} />
      </Screen>
    );
  }
  if (!wallet) return <Loading />;

  const min = wallet.topup_min_minor / 100;
  const max = wallet.topup_max_minor / 100;
  const chosen = custom ? parseShillings(custom) : amount;
  const amountError = custom && (chosen === null || chosen < min || chosen > max) ? t.wallet.amountRange(min, max) : null;
  const phoneE164 = toKenyanE164(phone);

  const topUp = async () => {
    if (!chosen || amountError || !phoneE164) return;
    setBusy(true);
    setMessage(null);
    try {
      const r = await startTopUp(chosen, phoneE164);
      setPending(r.intentId);
      setMessage({ tone: "info", text: t.wallet.checkPhone(formatMoney(chosen * 100, wallet.currency)) });
    } catch (e) {
      const err = e as TopUpError;
      setMessage({ tone: "danger", text: err.message || t.common.error });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <Card>
        <Text style={[type.small, { color: c.textSoft, fontWeight: "600" }]}>{t.wallet.balance}</Text>
        <Text accessibilityLiveRegion="polite" style={[type.title, { color: c.text, marginTop: space.xs }]}>
          {formatMoney(wallet.balance_minor, wallet.currency)}
        </Text>
        <Text style={[type.small, { color: c.textMuted, marginTop: space.sm }]}>{t.wallet.what}</Text>
      </Card>

      {!wallet.fees_enabled ? (
        <View style={{ marginTop: space.md }}><Notice>{t.wallet.freePeriod}</Notice></View>
      ) : null}

      <SectionTitle>{t.wallet.topUp}</SectionTitle>
      <ChipGroup<number>
        label={t.wallet.amount}
        value={custom ? null : amount}
        onChange={(v) => { setAmount(v); setCustom(""); }}
        options={QUICK_AMOUNTS.filter((a) => a >= min && a <= max).map((a) => ({ value: a, label: formatMoney(a * 100, wallet.currency) }))}
      />
      <Field
        label={t.wallet.otherAmount}
        help={t.wallet.amountRange(min, max)}
        error={amountError}
        keyboardType="number-pad"
        value={custom}
        onChangeText={setCustom}
        placeholder={String(min)}
      />
      <Field
        label={t.wallet.mpesaNumber}
        error={phone && !phoneE164 ? t.wallet.badPhone : null}
        keyboardType="phone-pad"
        autoComplete="tel"
        value={phone}
        onChangeText={setPhone}
        placeholder="0712 345 678"
      />
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
      <Button
        label={chosen && !amountError ? t.wallet.payWithMpesa(formatMoney(chosen * 100, wallet.currency)) : t.wallet.topUp}
        loading={busy || !!pending}
        disabled={!chosen || !!amountError || !phoneE164}
        onPress={() => void topUp()}
      />

      <SectionTitle>{t.wallet.feesTitle}</SectionTitle>
      <Card>
        {FEE_ORDER.map((s) => (
          <View key={s} style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: space.xs }}>
            <Text style={[type.body, { color: c.text }]}>{t.wallet.services[s]}</Text>
            <Text style={[type.body, { color: c.text, fontWeight: "600" }]}>{formatMoney(wallet.fees[s] ?? 0, wallet.currency)}</Text>
          </View>
        ))}
        <Text style={[type.small, { color: c.textMuted, marginTop: space.sm }]}>{t.wallet.feeRules}</Text>
      </Card>

      <SectionTitle>{t.wallet.history}</SectionTitle>
      {entries === null ? <Loading /> : entries.length === 0 ? (
        <EmptyState icon="receipt-outline" title={t.wallet.noHistory} hint={t.wallet.noHistoryHint} />
      ) : (
        entries.map((e) => (
          <View key={e.id} style={{ paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: c.border }}
            accessible accessibilityLabel={`${t.wallet.kinds[e.kind]}, ${formatMoney(e.amount_minor, wallet.currency)}, ${e.reference}`}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", gap: space.sm }}>
              <Text style={[type.body, { color: c.text, flex: 1 }]}>{e.description}</Text>
              <Text style={[type.body, { color: e.amount_minor > 0 ? c.success : c.text, fontWeight: "600" }]}>
                {`${e.amount_minor > 0 ? "+" : ""}${formatMoney(e.amount_minor, wallet.currency)}`}
              </Text>
            </View>
            <Text style={[type.small, { color: c.textMuted }]}>
              {`${formatKenyaDateTime(e.created_at, language)} · ${e.reference} · ${t.wallet.after(formatMoney(e.balance_after, wallet.currency))}`}
            </Text>
          </View>
        ))
      )}
      <Text style={[type.small, { color: c.textMuted, marginTop: space.lg }]}>{t.wallet.noWithdrawals}</Text>
    </Screen>
  );
}
