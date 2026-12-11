import { useCallback, useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, Loading, Notice, Screen } from "../../components/ui";
import { VehicleArt } from "../../components/VehicleArt";
import type { ArtKind } from "../../components/art";
import { useAuth } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import { supabase } from "../../lib/supabase";
import { chooseFile, takePhoto } from "../../lib/pickDocument";
import { base64ToBytes, MAX_FILE_BYTES, MIN_FILE_BYTES, storagePath } from "../../lib/verification";
import { services } from "../../features";
import { radius, space, type, useColors } from "../../theme/tokens";

const BUCKET = "verification-documents";
const COUNTRY = "KE";

type Side = "national_id_front" | "national_id_back";
type Submission = { id: string; status: "draft" | "pending" | "approved" | "rejected" | "expired" };
type Doc = { id: string; document_type: string; storage_path: string };
type Kind = "motorbike" | "tuktuk" | "saloon" | "light_truck";

const KINDS: { value: Kind; art: ArtKind }[] = [
  { value: "motorbike", art: "boda" },
  { value: "tuktuk", art: "tuktuk" },
  { value: "saloon", art: "taxi" },
  ...(services.cargo ? [{ value: "light_truck" as const, art: "cargo" as ArtKind }] : []),
];

/**
 * Becoming a driver in three steps, one decision per screen: what you drive, then the front and the
 * back of your national ID. The ID goes for checking and, during the pilot, that is enough to go online.
 * Licence, insurance and the rest are asked for later, from Drive & Earn, never up front.
 */
export default function DriveStart() {
  const c = useColors();
  const { t } = useI18n();
  const s = t.driveStart;
  const { session, refreshProfile } = useAuth();
  const [kind, setKind] = useState<Kind>("motorbike");
  const [step, setStep] = useState<0 | 1 | 2 | 3>(0);
  const [submission, setSubmission] = useState<Submission | null>(null);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState<"camera" | "file" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!supabase || !session) return;
    const sub = await supabase.from("verification_submissions").select("id, status")
      .eq("user_id", session.user.id).eq("country_code", COUNTRY).eq("capability", "identity")
      .order("created_at", { ascending: false }).limit(1);
    if (sub.error) return setError(t.common.error);
    const latest = (sub.data?.[0] as Submission | undefined) ?? null;
    let d: Doc[] = [];
    if (latest) {
      const r = await supabase.from("verification_documents").select("id, document_type, storage_path").eq("submission_id", latest.id);
      if (r.error) return setError(t.common.error);
      d = r.data as Doc[];
    }
    setSubmission(latest);
    setDocs(d);
    setLoaded(true);
  }, [session, t]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  // An ID already sent or approved needs no photos again: go straight to the last step.
  useEffect(() => {
    if (loaded && (submission?.status === "pending" || submission?.status === "approved") && step !== 0) setStep(3);
  }, [loaded, submission, step]);

  if (!session || !supabase) return <Screen><Notice>{t.common.signInRequired}</Notice></Screen>;
  if (!loaded) return error ? <Screen><Notice tone="danger">{error}</Notice><Button label={t.common.retry} onPress={() => void load()} /></Screen> : <Loading />;

  const db = supabase;
  const userId = session.user.id;
  const idSent = submission?.status === "pending" || submission?.status === "approved";

  /** A draft to put the photos in: the open one, a rejected one reopened, or a new one. */
  const draft = async (): Promise<Submission> => {
    if (submission?.status === "draft") return submission;
    if (submission?.status === "rejected") {
      const { error: e } = await db.from("verification_submissions").update({ status: "draft" }).eq("id", submission.id);
      if (e) throw new Error(e.message);
      return { ...submission, status: "draft" };
    }
    const { data, error: e } = await db.from("verification_submissions")
      .insert({ user_id: userId, country_code: COUNTRY, capability: "identity", status: "draft" }).select("id, status").single();
    if (e) throw new Error(e.message);
    return data as Submission;
  };

  const addPhoto = async (side: Side, source: "camera" | "file") => {
    setBusy(source);
    setError(null);
    try {
      const picked = source === "camera" ? await takePhoto(t.verification.cameraDenied) : await chooseFile(t.verification.fileType);
      if (!picked) return;
      if (picked.size && picked.size > MAX_FILE_BYTES) throw new Error(t.verification.fileTooLarge);
      const body = picked.base64 ? base64ToBytes(picked.base64) : new Uint8Array(await (await fetch(picked.uri)).arrayBuffer());
      if (body.byteLength > MAX_FILE_BYTES) throw new Error(t.verification.fileTooLarge);
      if (body.byteLength < MIN_FILE_BYTES) throw new Error(t.verification.fileEmpty);

      const sub = await draft();
      const path = storagePath(userId, sub.id, side, picked.mime);
      const up = await db.storage.from(BUCKET).upload(path, body, { contentType: picked.mime, upsert: false });
      if (up.error) throw new Error(up.error.message);
      const previous = sub.id === submission?.id ? docs.find((d) => d.document_type === side) : undefined;
      if (previous) {
        const del = await db.from("verification_documents").delete().eq("id", previous.id);
        if (del.error) { await db.storage.from(BUCKET).remove([path]); throw new Error(del.error.message); }
      }
      const ins = await db.from("verification_documents").insert({ submission_id: sub.id, document_type: side, storage_path: path, expires_on: null });
      if (ins.error) { await db.storage.from(BUCKET).remove([path]); throw new Error(ins.error.message); }
      if (previous) await db.storage.from(BUCKET).remove([previous.storage_path]);

      if (side === "national_id_back") {
        // Both sides in: send the ID for checking. The database refuses it if a side is missing.
        const { error: e } = await db.from("verification_submissions").update({ status: "pending" }).eq("id", sub.id);
        if (e) throw new Error(e.message);
        await refreshProfile();
        await load();
        setStep(3);
      } else {
        await load();
        setStep(2);
      }
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : t.common.error);
    } finally {
      setBusy(null);
    }
  };

  const progress = (
    <View style={{ marginBottom: space.xl }}>
      <Text style={[type.caption, { color: c.textMuted, marginBottom: space.xs }]}>{s.stepOf(Math.min(step, 2) + 1)}</Text>
      <View style={[styles.track, { backgroundColor: c.border }]}>
        <View style={[styles.bar, { backgroundColor: c.brand, width: `${Math.round(((step + 1) / 4) * 100)}%` }]} />
      </View>
    </View>
  );

  if (step === 0) {
    return (
      <Screen>
        {progress}
        <Text accessibilityRole="header" style={[type.title, { color: c.text }]}>{s.whatTitle}</Text>
        <Text style={[type.body, { color: c.textSoft, marginTop: space.xs, marginBottom: space.lg }]}>{s.whatHint}</Text>
        <View accessibilityRole="radiogroup" style={styles.kinds}>
          {KINDS.map((k) => {
            const on = kind === k.value;
            return (
              <Pressable key={k.value} accessibilityRole="radio" accessibilityState={{ checked: on }} accessibilityLabel={s.kinds[k.value]}
                onPress={() => setKind(k.value)}
                style={({ pressed }) => [styles.kind, {
                  borderColor: on ? c.brand : c.border, backgroundColor: on ? c.brandSoft : c.surface, opacity: pressed ? 0.85 : 1,
                }]}>
                <VehicleArt kind={k.art} width={72} />
                <Text style={[type.subheading, { color: c.text, marginTop: space.xs }]}>{s.kinds[k.value]}</Text>
                <Text style={[type.caption, { color: c.textMuted }]}>{s.kindHints[k.value]}</Text>
              </Pressable>
            );
          })}
        </View>
        <View style={{ marginTop: space.xl }}>
          <Button label={s.continue} onPress={() => setStep(idSent ? 3 : 1)} />
        </View>
      </Screen>
    );
  }

  if (step === 1 || step === 2) {
    const side: Side = step === 1 ? "national_id_front" : "national_id_back";
    const has = docs.some((d) => d.document_type === side) && submission?.status === "draft";
    return (
      <Screen>
        {progress}
        <Text accessibilityRole="header" style={[type.title, { color: c.text }]}>{step === 1 ? s.frontTitle : s.backTitle}</Text>
        <Text style={[type.body, { color: c.textSoft, marginTop: space.xs, marginBottom: space.lg }]}>{step === 1 ? s.frontHint : s.backHint}</Text>
        <View style={[styles.frame, { borderColor: has ? c.success : c.brand, backgroundColor: c.surface }]}>
          <Ionicons name={has ? "checkmark-circle" : "card-outline"} size={56} color={has ? c.success : c.brand} />
          <Text style={[type.subheading, { color: c.text, marginTop: space.sm }]}>{step === 1 ? s.frontLabel : s.backLabel}</Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.xs, marginVertical: space.md }}>
          <Ionicons name="sunny-outline" size={16} color={c.textMuted} />
          <Text style={[type.small, { color: c.textMuted, flex: 1 }]}>{s.photoTips}</Text>
        </View>
        {error ? <Notice tone="danger">{error}</Notice> : null}
        <Button label={s.takePhoto} loading={busy === "camera"} disabled={busy !== null} onPress={() => void addPhoto(side, "camera")} />
        <Button variant="quiet" label={s.chooseFile} loading={busy === "file"} disabled={busy !== null} onPress={() => void addPhoto(side, "file")} />
        {step === 2 ? <Button variant="quiet" label={s.back} disabled={busy !== null} onPress={() => setStep(1)} /> : null}
        <Text style={[type.caption, { color: c.textMuted, marginTop: space.md, textAlign: "center" }]}>{t.verification.privacy}</Text>
      </Screen>
    );
  }

  return (
    <Screen>
      {progress}
      <View style={{ alignItems: "center", marginBottom: space.lg }}>
        <View style={[styles.done, { backgroundColor: c.successSoft }]}>
          <Ionicons name="checkmark" size={44} color={c.success} />
        </View>
      </View>
      <Text accessibilityRole="header" style={[type.title, { color: c.text, textAlign: "center" }]}>{s.readyTitle}</Text>
      <Text style={[type.body, { color: c.textSoft, marginTop: space.sm, marginBottom: space.xl, textAlign: "center" }]}>{s.readyBody}</Text>
      <Button label={s.addVehicle} onPress={() => router.replace({ pathname: "/drive/vehicles", params: { category: kind, next: "start" } })} />
      <Button variant="quiet" label={s.later} onPress={() => router.back()} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  track: { height: 6, borderRadius: 3, overflow: "hidden" },
  bar: { height: "100%", borderRadius: 3 },
  kinds: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
  kind: { flexBasis: "47%", flexGrow: 1, borderWidth: 2, borderRadius: radius.lg, padding: space.md, alignItems: "flex-start" },
  frame: { height: 200, borderWidth: 2, borderStyle: "dashed", borderRadius: radius.xl, alignItems: "center", justifyContent: "center" },
  done: { width: 88, height: 88, borderRadius: 44, alignItems: "center", justifyContent: "center" },
});
