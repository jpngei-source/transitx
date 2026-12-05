import { useCallback, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, Card, Field, Loading, Notice, Screen, SectionTitle } from "../components/ui";
import { useAuth } from "../auth/AuthProvider";
import { useI18n } from "../i18n";
import type { AbuseRule } from "../i18n/en";
import { supabase } from "../lib/supabase";
import { formatKenyaDateTime } from "../lib/rides";
import { restrictedNow, useStanding } from "../lib/standing";
import { radius, space, type, useColors } from "../theme/tokens";

const RULES: AbuseRule[] = ["cancel_after_reveal", "abandoned_negotiation", "number_share"];
const AUTO_WARNINGS = 2;

// Account standing: what the checks look for, the person's warnings, any restriction, and the appeal.
export default function StandingScreen() {
  const c = useColors();
  const { t, language } = useI18n();
  const { session } = useAuth();
  const { standing, failed, reload } = useStanding(session?.user.id ?? null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "info" | "danger"; text: string } | null>(null);
  const [showRules, setShowRules] = useState(false);

  useFocusEffect(useCallback(() => { void reload(); }, [reload]));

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
  if (!standing) return <Loading />;

  const s = t.standing;
  const restricted = restrictedNow(standing);
  const underReview = standing.case_status === "open";
  const good = !restricted && !underReview && standing.warnings.length === 0;
  const tooShort = text.trim().length > 0 && text.trim().length < 10;

  const appeal = async () => {
    if (!standing.case_id || text.trim().length < 10) return setMessage({ tone: "danger", text: s.appealTooShort });
    setBusy(true);
    setMessage(null);
    const { error } = await supabase!.rpc("appeal_abuse_case", { p_case: standing.case_id, p_text: text.trim() });
    setBusy(false);
    if (error) return setMessage({ tone: "danger", text: error.message || t.common.error });
    setText("");
    setMessage({ tone: "info", text: s.appealSent });
    await reload();
  };

  return (
    <Screen>
      {/* Where the person stands, in one card. */}
      <Card style={restricted ? { borderColor: c.danger } : underReview ? { borderColor: c.warning } : good ? { borderColor: c.success } : undefined}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
          <Ionicons
            name={restricted ? "lock-closed" : underReview ? "hourglass-outline" : good ? "shield-checkmark" : "alert-circle"}
            size={26}
            color={restricted ? c.danger : underReview || !good ? c.warning : c.success}
          />
          <Text accessibilityRole="header" style={[type.heading, { color: c.text, flex: 1 }]}>
            {restricted
              ? s.restricted(formatKenyaDateTime(standing.restricted_until!, language))
              : underReview ? s.underReview
              : good ? s.good
              : t.account.standingWarned(standing.warnings.length)}
          </Text>
        </View>
        <Text style={[type.small, { color: c.textSoft, marginTop: space.sm }]}>
          {restricted ? s.restrictedHint : underReview ? s.underReviewHint : good ? s.goodHint : s.steps}
        </Text>
        {standing.decision_note && (restricted || standing.case_status === "lifted" || standing.case_status === "dismissed") ? (
          <Text style={[type.small, { color: c.text, marginTop: space.sm }]}>{s.adminNote(standing.decision_note)}</Text>
        ) : null}
        {standing.case_status === "lifted" || standing.case_status === "dismissed" ? (
          <Text style={[type.small, { color: c.success, fontWeight: "600", marginTop: space.sm }]}>
            {standing.case_status === "lifted" ? s.lifted : s.dismissed}
          </Text>
        ) : null}
      </Card>

      {/* The appeal: once per restriction. */}
      {standing.can_appeal || (standing.appeal_status && standing.appeal_status !== "none") ? (
        <>
          <SectionTitle>{s.appealTitle}</SectionTitle>
          {standing.can_appeal ? (
            <>
              <Text style={[type.small, { color: c.textSoft, marginBottom: space.md }]}>{s.appealHelp}</Text>
              <Field
                label={s.appealLabel}
                value={text}
                onChangeText={setText}
                multiline
                maxLength={1000}
                error={tooShort ? s.appealTooShort : null}
                help={`${text.trim().length} / 1000`}
                style={{ minHeight: 120, textAlignVertical: "top" }}
              />
              <Button label={s.appealSend} loading={busy} disabled={text.trim().length < 10} onPress={() => void appeal()} />
            </>
          ) : standing.appeal_status && standing.appeal_status !== "none" ? (
            <Card>
              <Text style={[type.subheading, { color: standing.appeal_status === "overturned" ? c.success : c.text }]}>
                {standing.appeal_status === "pending" ? s.appealPending
                  : standing.appeal_status === "overturned" ? s.appealOverturned : s.appealUpheld}
              </Text>
              {standing.appeal_note ? <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>{s.appealNote(standing.appeal_note)}</Text> : null}
            </Card>
          ) : null}
        </>
      ) : null}
      {message ? <View style={{ marginTop: space.md }}><Notice tone={message.tone}>{message.text}</Notice></View> : null}

      {standing.warnings.length > 0 ? (
        <>
          <SectionTitle>{s.warningsTitle}</SectionTitle>
          {standing.warnings.map((w) => (
            <View key={`${w.level}-${w.at}`} style={{ padding: space.md, borderRadius: radius.md, backgroundColor: c.warningSoft, marginBottom: space.sm }}>
              <Text style={[type.small, { color: c.text, fontWeight: "600" }]}>
                {`${s.warning(w.level, AUTO_WARNINGS)} · ${formatKenyaDateTime(w.at, language)}`}
              </Text>
              <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>{s.rules[w.rule]}</Text>
            </View>
          ))}
        </>
      ) : null}

      {/* How the checks work: one tap away for anyone who wants to know, out of the way for everyone else. */}
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: showRules }} onPress={() => setShowRules((v) => !v)}
        style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: space.xs, marginTop: space.xl, opacity: pressed ? 0.7 : 1 })}>
        <Ionicons name="information-circle-outline" size={18} color={c.brand} />
        <Text style={[type.small, { color: c.brand, fontWeight: "600" }]}>{showRules ? s.hideHowItWorks : s.howItWorks}</Text>
      </Pressable>
      {showRules ? (
        <Card style={{ marginTop: space.sm }}>
          {RULES.map((r, i) => (
            <Text key={r} style={[type.small, { color: c.text, marginTop: i === 0 ? 0 : space.xs }]}>{`• ${s.rules[r]} (${s.ruleLimits[i]})`}</Text>
          ))}
          <Text style={[type.small, { color: c.textSoft, marginTop: space.sm }]}>{s.steps}</Text>
        </Card>
      ) : null}
    </Screen>
  );
}
