import { useCallback, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, Card, Loading, Notice, Screen } from "../../components/ui";
import { useAuth } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import type { Strings } from "../../i18n/en";
import { supabase } from "../../lib/supabase";
import { space, type, useColors } from "../../theme/tokens";

type Capability = keyof Strings["verification"]["capabilities"];
type Status = "draft" | "pending" | "approved" | "rejected" | "expired";

type Requirement = {
  capability: Capability;
  document_type: string;
  label: string;
  why: string;
  mandatory: boolean;
  sort_order: number;
};

type Submission = { capability: Capability; status: Status; rejection_reason: string | null; expires_at: string | null };

const ORDER: Capability[] = [
  "identity",
  "share_private_journeys",
  "carry_cargo_for_hire",
  "drive_commercial_passengers",
  "operate_public_transport",
  "verified_business",
];

// Reads requirements and the user's submissions straight from the database (row-level security
// limits submissions to the user's own). Nothing here is sample data.
export default function Verification() {
  const c = useColors();
  const { t } = useI18n();
  const { session } = useAuth();
  const [requirements, setRequirements] = useState<Requirement[] | null>(null);
  const [submissions, setSubmissions] = useState<Submission[]>([]);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    if (!supabase || !session) return;
    setFailed(false);
    const [req, sub] = await Promise.all([
      supabase
        .from("verification_requirements")
        .select("capability, document_type, label, why, mandatory, sort_order")
        .eq("country_code", "KE")
        .order("sort_order"),
      supabase
        .from("verification_submissions")
        .select("capability, status, rejection_reason, expires_at")
        .eq("user_id", session.user.id)
        .order("created_at", { ascending: false }),
    ]);
    if (req.error || sub.error) {
      setFailed(true);
      return;
    }
    setRequirements(req.data as Requirement[]);
    setSubmissions(sub.data as Submission[]);
  }, [session]);

  // Reload whenever the screen comes back into view, so statuses update after a submission.
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  if (!session) return <Screen><Notice>{t.common.signInRequired}</Notice></Screen>;
  if (failed) {
    return (
      <Screen>
        <Notice tone="danger">{t.common.error}</Notice>
        <Button label={t.common.retry} onPress={() => void load()} />
      </Screen>
    );
  }
  if (!requirements) return <Loading />;

  const statusLabel = (s?: Status) => (s ? t.verification[s] : t.verification.notStarted);

  return (
    <Screen>
      <Text style={[type.body, { color: c.textSoft, marginBottom: space.lg }]}>{t.verification.intro}</Text>
      <Notice>{t.verification.privacy}</Notice>
      {ORDER.map((cap) => {
        const docs = requirements.filter((r) => r.capability === cap);
        if (docs.length === 0) return null;
        const latest = submissions.find((s) => s.capability === cap);
        const tone = latest?.status === "approved" ? c.success : latest?.status === "rejected" ? c.danger : c.textMuted;
        return (
          <Pressable
            key={cap}
            accessibilityRole="button"
            accessibilityLabel={`${t.verification.capabilities[cap]}, ${statusLabel(latest?.status)}`}
            onPress={() => router.push({ pathname: "/verification/[capability]", params: { capability: cap } })}
            style={({ pressed }) => ({ opacity: pressed ? 0.8 : 1, marginBottom: space.md })}
          >
          <Card>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space.sm, marginBottom: space.sm }}>
              <Text style={[type.subheading, { color: c.text, flex: 1 }]}>{t.verification.capabilities[cap]}</Text>
              <Text style={[type.caption, { color: tone }]}>{statusLabel(latest?.status)}</Text>
              <Ionicons name="chevron-forward" size={18} color={c.textMuted} />
            </View>
            {latest?.status === "rejected" && latest.rejection_reason ? (
              <Notice tone="danger">{`${t.verification.reason}: ${latest.rejection_reason}`}</Notice>
            ) : null}
            {docs.map((d) => (
              <View key={d.document_type} style={{ paddingVertical: space.xs }}>
                <Text style={[type.body, { color: c.text }]}>
                  {d.label}
                  <Text style={[type.caption, { color: c.textMuted }]}>{`  ${d.mandatory ? t.verification.required : t.verification.optional}`}</Text>
                </Text>
                <Text style={[type.small, { color: c.textMuted }]}>{`${t.verification.why}: ${d.why}`}</Text>
              </View>
            ))}
          </Card>
          </Pressable>
        );
      })}
    </Screen>
  );
}
