import { Share, Text, View } from "react-native";
import { useFocusEffect } from "expo-router";
import { useCallback } from "react";
import { Button, Card, Loading, Notice, Screen } from "../components/ui";
import { useAuth } from "../auth/AuthProvider";
import { useI18n } from "../i18n";
import { useMyInvites } from "../lib/invites";
import { formatMoney } from "../lib/rides";
import { space, type, useColors } from "../theme/tokens";

// Invite friends: your personal code, one button to share it (WhatsApp, SMS…), and what you've earned.
export default function InviteScreen() {
  const c = useColors();
  const { t } = useI18n();
  const { session, profile } = useAuth();
  const { invites, failed, reload } = useMyInvites(session?.user.id ?? null);

  useFocusEffect(useCallback(() => { void reload(); }, [reload]));

  if (!session) return <Screen title={t.invite.title}><Notice>{t.invite.signIn}</Notice></Screen>;
  if (failed) return <Screen title={t.invite.title}><Notice tone="danger">{t.common.error}</Notice></Screen>;
  if (!invites) return <Loading />;

  const reward = formatMoney(invites.reward_max_minor, "KES");
  const message = t.invite.message(profile?.display_name?.split(" ")[0] ?? "", invites.invite_code, invites.download_url);

  const share = async () => {
    try { await Share.share({ message }); } catch { /* closed */ }
  };

  return (
    <Screen title={t.invite.title}>
      <Text style={[type.body, { color: c.textSoft, marginBottom: space.lg }]}>
        {invites.reward_max_minor > 0 ? t.invite.lead(reward) : t.invite.leadNoReward}
      </Text>

      <Card style={{ alignItems: "center", marginBottom: space.lg }}>
        <Text style={[type.small, { color: c.textMuted }]}>{t.invite.yourCode}</Text>
        <Text selectable accessibilityLabel={t.invite.yourCode + " " + invites.invite_code.split("").join(" ")}
          style={{ fontSize: 34, fontWeight: "800", letterSpacing: 3, color: c.text, marginVertical: space.sm }}>
          {invites.invite_code}
        </Text>
        <Text style={[type.small, { color: c.textMuted }]}>{t.invite.holdToCopy}</Text>
      </Card>

      <Button label={t.invite.share} onPress={() => void share()} />

      <View style={{ flexDirection: "row", gap: space.md, marginTop: space.xl }}>
        <Card style={{ flex: 1 }}>
          <Text style={[type.heading, { color: c.text }]}>{invites.joined}</Text>
          <Text style={[type.small, { color: c.textMuted }]}>{t.invite.joined}</Text>
        </Card>
        <Card style={{ flex: 1 }}>
          <Text style={[type.heading, { color: c.text }]}>{formatMoney(invites.earned_minor, "KES")}</Text>
          <Text style={[type.small, { color: c.textMuted }]}>{t.invite.earned}</Text>
        </Card>
      </View>

      <Text style={[type.small, { color: c.textMuted, marginTop: space.xl }]}>{t.invite.how(reward)}</Text>
      {invites.invited_by ? (
        <Text style={[type.small, { color: c.textMuted, marginTop: space.sm }]}>{t.invite.invitedBy(invites.invited_by)}</Text>
      ) : null}
    </Screen>
  );
}
