// Delete account. Google Play requires it in the app for any app with sign-up. The server keeps the
// trip and payment records others rely on, without the person's name, and removes everything else.
import { useState } from "react";
import { Text, View } from "react-native";
import { router } from "expo-router";
import { Button, Field, Notice, Screen } from "../components/ui";
import { useAuth } from "../auth/AuthProvider";
import { useI18n } from "../i18n";
import { formatMoney } from "../lib/rides";
import { useWallet } from "../lib/wallet";
import { space, type, useColors } from "../theme/tokens";

export default function DeleteAccount() {
  const c = useColors();
  const { t } = useI18n();
  const d = t.account.del;
  const { session, deleteAccount } = useAuth();
  const { wallet } = useWallet(session?.user.id ?? null);
  const [word, setWord] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      await deleteAccount(word);
      setDone(true);
    } catch (e) {
      const msg = (e as Error).message;
      setError(msg && !/fetch|network/i.test(msg) ? msg : d.failed);
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <Screen title={d.title}>
        <Notice tone="info">{d.done}</Notice>
        <View style={{ marginTop: space.lg }}>
          <Button label={d.home} onPress={() => router.replace("/")} />
        </View>
      </Screen>
    );
  }

  return (
    <Screen title={d.title}>
      <Text style={[type.heading, { color: c.text, marginBottom: space.md }]}>{d.lead}</Text>
      <Text style={[type.body, { color: c.textSoft, marginBottom: space.md }]}>{d.removed}</Text>
      <Text style={[type.body, { color: c.textSoft, marginBottom: space.md }]}>{d.kept}</Text>
      {wallet && wallet.balance_minor > 0 ? (
        <Notice tone="warning">{d.wallet(formatMoney(wallet.balance_minor, wallet.currency))}</Notice>
      ) : null}
      <View style={{ marginTop: space.lg, gap: space.md }}>
        <Field label={d.confirmLabel} value={word} onChangeText={setWord} autoCapitalize="characters" autoCorrect={false} />
        {error ? <Notice tone="danger">{error}</Notice> : null}
        <Button
          variant="danger"
          label={busy ? d.working : d.button}
          loading={busy}
          disabled={word.trim().toUpperCase() !== "DELETE"}
          onPress={() => void go()}
        />
      </View>
    </Screen>
  );
}
