import { Text, View } from "react-native";
import { router } from "expo-router";
import { Button, Card, Notice, Row, Screen, Segmented, TrustBadgeChip } from "../../components/ui";
import { useAuth, type AppMode } from "../../auth/AuthProvider";
import { languageNames, useI18n, type Language } from "../../i18n";
import { isBackendConfigured } from "../../lib/supabase";
import { displayKenyanPhone } from "../../lib/phone";
import { formatMoney } from "../../lib/rides";
import { useWallet } from "../../lib/wallet";
import { useAppUpdates } from "../../lib/appUpdates";
import { restrictedNow, useStanding } from "../../lib/standing";
import { space, type, useColors } from "../../theme/tokens";

export default function Account() {
  const c = useColors();
  const { t, language, setLanguage } = useI18n();
  const { session, profile, badge, mode, setMode, updateProfile, signOut } = useAuth();
  const { wallet } = useWallet(session?.user.id ?? null);
  const { standing } = useStanding(session?.user.id ?? null);
  const updates = useAppUpdates();
  const updatesHint = updates.newerApk ? t.account.updatesApk(updates.newerApk.version)
    : updates.readyToRestart ? t.account.updatesReady
    : updates.check === "checking" ? t.account.updatesChecking
    : updates.check === "upToDate" ? t.account.updatesLatest(updates.version)
    : updates.check === "failed" ? t.account.updatesFailed
    : t.account.updatesHint(updates.version);

  const chooseLanguage = (l: Language) => {
    setLanguage(l);
    if (session) void updateProfile({ preferred_language: l }).catch(() => undefined);
  };

  return (
    <Screen title={t.account.title}>
      {session && profile ? (
        <Card style={{ marginBottom: space.xl }}>
          <Text style={[type.heading, { color: c.text }]}>{profile.display_name}</Text>
          {profile.phone ? (
            <Text style={[type.small, { color: c.textMuted, marginBottom: space.sm }]}>{displayKenyanPhone(profile.phone)}</Text>
          ) : null}
          {badge ? <TrustBadgeChip badge={badge} /> : null}
        </Card>
      ) : (
        <Card style={{ marginBottom: space.xl }}>
          <Text style={[type.heading, { color: c.text, marginBottom: space.xs }]}>{t.account.signedOutTitle}</Text>
          <Text style={[type.body, { color: c.textSoft, marginBottom: space.lg }]}>{t.account.signedOutBody}</Text>
          {isBackendConfigured ? (
            <Button label={t.account.signIn} onPress={() => router.push("/sign-in")} />
          ) : (
            <Notice tone="warning">{t.common.backendMissing}</Notice>
          )}
        </Card>
      )}

      {session ? (
        <Row
          icon="wallet-outline"
          label={t.account.wallet}
          hint={wallet ? t.account.walletHint(formatMoney(wallet.balance_minor, wallet.currency)) : undefined}
          onPress={() => router.push("/wallet")}
        />
      ) : null}
      {/* Shown signed out too, so people know it exists; the screen asks them to sign in. */}
      <Row
        icon="gift-outline"
        label={t.account.invite}
        hint={t.account.inviteHint(formatMoney(2000, "KES"))}
        onPress={() => router.push("/invite")}
      />
      {session ? (
        <Row
          icon={restrictedNow(standing) ? "lock-closed-outline" : standing?.warnings.length ? "alert-circle-outline" : "ribbon-outline"}
          label={t.account.standing}
          hint={restrictedNow(standing) ? t.account.standingRestricted
            : standing?.warnings.length ? t.account.standingWarned(standing.warnings.length) : t.account.standingHint}
          onPress={() => router.push("/standing")}
        />
      ) : null}
      {session ? (
        <Row
          icon="shield-checkmark-outline"
          label={t.account.verification}
          hint={t.account.verificationHint}
          onPress={() => router.push("/verification")}
        />
      ) : null}
      {session ? (
        <Row
          icon="alert-circle-outline"
          label={t.account.contacts}
          hint={t.account.contactsHint}
          onPress={() => router.push("/safety/contacts")}
        />
      ) : null}
      {session ? (
        <Row
          icon="construct-outline"
          label={t.roadHelp.listYours}
          hint={t.roadHelp.listYoursHint}
          onPress={() => router.push("/road-help/listings")}
        />
      ) : null}

      <View style={{ marginTop: space.lg, gap: space.sm }}>
        <Text style={[type.small, { color: c.textSoft, fontWeight: "600" }]}>{t.account.mode}</Text>
        <Segmented<AppMode>
          label={t.account.mode}
          value={mode}
          onChange={(m) => void setMode(m)}
          options={[
            { value: "travel", label: t.modes.travel },
            { value: "provide", label: t.modes.provide },
          ]}
        />
      </View>

      <View style={{ marginTop: space.lg, gap: space.sm }}>
        <Text style={[type.small, { color: c.textSoft, fontWeight: "600" }]}>{t.account.language}</Text>
        <Segmented<Language>
          label={t.account.language}
          value={language}
          onChange={chooseLanguage}
          options={(Object.keys(languageNames) as Language[]).map((l) => ({ value: l, label: languageNames[l] }))}
        />
      </View>

      <View style={{ marginTop: space.lg }}>
        <Row
          icon={updates.newerApk ? "download-outline" : updates.readyToRestart ? "sparkles-outline" : "refresh-outline"}
          label={t.account.updates}
          hint={updatesHint}
          onPress={() => updates.newerApk ? updates.openDownload() : updates.readyToRestart ? updates.restart() : void updates.checkNow()}
        />
      </View>

      {session ? (
        <View style={{ marginTop: space.xxl }}>
          <Button variant="quiet" label={t.account.signOut} onPress={() => void signOut()} />
        </View>
      ) : null}
      {session ? (
        <View style={{ marginTop: space.lg }}>
          <Row icon="trash-outline" label={t.account.deleteAccount} hint={t.account.deleteHint} onPress={() => router.push("/account-delete")} />
        </View>
      ) : null}
    </Screen>
  );
}
