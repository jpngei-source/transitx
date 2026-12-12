import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import { Button, Card, ChipGroup, EmptyState, Field, Loading, Notice, Row, Screen, SectionTitle } from "../components/ui";
import { useAuth } from "../auth/AuthProvider";
import { useI18n } from "../i18n";
import { supabase } from "../lib/supabase";
import { formatKenyaDateTime, formatMoney } from "../lib/rides";
import { displayKenyanPhone, toKenyanE164 } from "../lib/phone";
import {
  claimSendMoney, cleanMpesaCode, mySendMoneyClaims, mySignupBonus, parseShillings, recheckTopUps, redeemPromo, sendMoneyDetails,
  startTopUp, topUpStatus, TopUpError, useWallet, type FeeService, type SendMoneyClaim, type SendMoneyDetails, type SignupBonus,
  type WalletEntry,
} from "../lib/wallet";
import { space, type, useColors } from "../theme/tokens";

const QUICK_AMOUNTS = [50, 100, 200, 500];
const FEE_ORDER: FeeService[] = ["motorbike", "tuktuk", "car", "ride_share"];

// The wallet: balance, an M-Pesa top-up, what fees cost, and every movement with its reference.
// While the owner has Send Money switched on (before the till's M-Pesa prompt is live), top-ups are
// sent to the owner's number by hand and the person types the M-Pesa code; an admin checks it.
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
  const [sendMoney, setSendMoney] = useState<SendMoneyDetails | null>(null);
  const [claims, setClaims] = useState<SendMoneyClaim[]>([]);
  const [code, setCode] = useState("");
  const [bonus, setBonus] = useState<SignupBonus | null>(null);
  const [promo, setPromo] = useState("");
  const [promoBusy, setPromoBusy] = useState(false);
  const [promoMessage, setPromoMessage] = useState<{ tone: "info" | "danger"; text: string } | null>(null);

  const loadEntries = useCallback(async () => {
    if (!supabase || !session) return;
    const { data } = await supabase
      .from("wallet_entries")
      .select("id, kind, amount_minor, balance_after, reference, description, created_at")
      .order("created_at", { ascending: false })
      .limit(50);
    if (data) setEntries((data as WalletEntry[]).map((e) => ({ ...e, amount_minor: Number(e.amount_minor), balance_after: Number(e.balance_after) })));
  }, [session]);

  const loadSendMoney = useCallback(async () => {
    if (!session) return;
    const [d, c] = await Promise.all([sendMoneyDetails(), mySendMoneyClaims()]);
    setSendMoney(d);
    setClaims(c);
  }, [session]);

  const loadBonus = useCallback(async () => {
    if (!session) return;
    setBonus(await mySignupBonus());
  }, [session]);

  useFocusEffect(useCallback(() => { void reload(); void loadEntries(); void loadSendMoney(); void loadBonus(); },
    [reload, loadEntries, loadSendMoney, loadBonus]));
  useEffect(() => { void loadBonus(); }, [wallet?.balance_minor, loadBonus]);
  useEffect(() => { void loadSendMoney(); }, [wallet?.balance_minor, loadSendMoney]);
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
  if (!wallet || !sendMoney) return <Loading />;

  const min = wallet.topup_min_minor / 100;
  const max = wallet.topup_max_minor / 100;
  const chosen = custom ? parseShillings(custom) : amount;
  const amountError = custom && (chosen === null || chosen < min || chosen > max) ? t.wallet.amountRange(min, max) : null;
  const phoneE164 = toKenyanE164(phone);

  const mpesaCode = cleanMpesaCode(code);
  const manual = sendMoney.enabled && !!sendMoney.number && !!sendMoney.name;

  const claim = async () => {
    if (!chosen || amountError || !phoneE164 || !mpesaCode) return;
    setBusy(true);
    setMessage(null);
    try {
      await claimSendMoney(chosen, mpesaCode, phoneE164);
      setCode("");
      setMessage({ tone: "info", text: t.wallet.claimed });
      await loadSendMoney();
    } catch (e) {
      setMessage({ tone: "danger", text: (e as TopUpError).message || t.common.error });
    } finally {
      setBusy(false);
    }
  };

  const applyPromo = async () => {
    if (!promo.trim()) return;
    setPromoBusy(true);
    setPromoMessage(null);
    try {
      const r = await redeemPromo(promo);
      if (r.ok) {
        setPromo("");
        setPromoMessage({ tone: "info", text: r.amount_minor > 0
          ? t.wallet.promoAdded(formatMoney(r.amount_minor, wallet.currency))
          : t.wallet.inviteSaved(r.message || "") });
        void reload();
      } else {
        setPromoMessage({ tone: "danger", text: r.message || t.common.error });
      }
    } catch (e) {
      setPromoMessage({ tone: "danger", text: (e as TopUpError).message || t.common.error });
    } finally {
      setPromoBusy(false);
    }
  };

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
      {bonus && !bonus.unlocked && bonus.topups_left > 0 ? (
        <View style={{ marginTop: space.md }}>
          <Notice>{t.wallet.bonusLocked(bonus.topups_left, bonus.topups_total, formatMoney(bonus.amount_minor, wallet.currency))}</Notice>
        </View>
      ) : null}

      <SectionTitle>{t.wallet.promoTitle}</SectionTitle>
      <Field
        label={t.wallet.promoLabel}
        autoCapitalize="characters"
        autoCorrect={false}
        maxLength={24}
        value={promo}
        onChangeText={(v) => { setPromo(v); setPromoMessage(null); }}
        placeholder="BODA50"
      />
      {promoMessage ? <Notice tone={promoMessage.tone}>{promoMessage.text}</Notice> : null}
      <Button variant="secondary" label={t.wallet.promoButton} loading={promoBusy} disabled={!promo.trim()} onPress={() => void applyPromo()} />
      <View style={{ marginTop: space.md }}>
        <Row icon="gift-outline" label={t.account.invite} hint={t.account.inviteHint(formatMoney(2000, wallet.currency))}
          onPress={() => router.push("/invite")} />
      </View>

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
      {manual ? (
        <Card style={{ marginBottom: space.md }}>
          <Text style={[type.small, { color: c.textSoft, fontWeight: "600" }]}>{t.wallet.sendMoneyTo}</Text>
          <Text selectable style={[type.heading, { color: c.text, marginTop: space.xs }]}>
            {`${displayKenyanPhone(sendMoney.number!)} · ${sendMoney.name}`}
          </Text>
          <Text style={[type.small, { color: c.textMuted, marginTop: space.sm }]}>
            {t.wallet.sendMoneySteps(displayKenyanPhone(sendMoney.number!), sendMoney.name!)}
          </Text>
        </Card>
      ) : null}
      <Field
        label={manual ? t.wallet.sentFrom : t.wallet.mpesaNumber}
        error={phone && !phoneE164 ? t.wallet.badPhone : null}
        keyboardType="phone-pad"
        autoComplete="tel"
        value={phone}
        onChangeText={setPhone}
        placeholder="0712 345 678"
      />
      {manual ? (
        <Field
          label={t.wallet.mpesaCode}
          help={t.wallet.mpesaCodeHelp}
          error={code.trim() && !mpesaCode ? t.wallet.badCode : null}
          autoCapitalize="characters"
          autoCorrect={false}
          maxLength={14}
          value={code}
          onChangeText={setCode}
          placeholder="SLK4H7XYZ2"
        />
      ) : null}
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
      {manual ? (
        <Button
          label={chosen && !amountError ? t.wallet.claim(formatMoney(chosen * 100, wallet.currency)) : t.wallet.topUp}
          loading={busy}
          disabled={!chosen || !!amountError || !phoneE164 || !mpesaCode}
          onPress={() => void claim()}
        />
      ) : (
        <Button
          label={chosen && !amountError ? t.wallet.payWithMpesa(formatMoney(chosen * 100, wallet.currency)) : t.wallet.topUp}
          loading={busy || !!pending}
          disabled={!chosen || !!amountError || !phoneE164}
          onPress={() => void topUp()}
        />
      )}
      {claims.length > 0 ? (
        <>
          <SectionTitle>{t.wallet.yourClaims}</SectionTitle>
          {claims.map((cl) => (
            <View key={cl.id} style={{ paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: c.border }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", gap: space.sm }}>
                <Text style={[type.body, { color: c.text, flex: 1 }]}>{`${formatMoney(cl.amount_minor, wallet.currency)} · ${cl.code}`}</Text>
                <Text style={[type.small, { color: cl.status === "succeeded" ? c.success : cl.status === "failed" ? c.danger : c.textSoft, fontWeight: "600" }]}>
                  {t.wallet.claimStatus[cl.status]}
                </Text>
              </View>
              <Text style={[type.small, { color: c.textMuted }]}>
                {cl.status === "failed" && cl.detail ? `${formatKenyaDateTime(cl.created_at, language)} · ${cl.detail}` : formatKenyaDateTime(cl.created_at, language)}
              </Text>
            </View>
          ))}
        </>
      ) : null}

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
