import { useCallback, useState } from "react";
import { Linking, Platform, Text, View } from "react-native";
import { Stack, useFocusEffect, useLocalSearchParams } from "expo-router";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, Card, Field, Loading, Notice, Screen } from "../../components/ui";
import { useAuth } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import type { Strings } from "../../i18n/en";
import { supabase } from "../../lib/supabase";
import {
  acceptedMime, base64ToBytes, displayDate, MAX_FILE_BYTES, MIN_FILE_BYTES, missingRequired, parseExpiry, storagePath, type Requirement,
} from "../../lib/verification";
import { space, type, useColors } from "../../theme/tokens";

type Capability = keyof Strings["verification"]["capabilities"];
type Status = "draft" | "pending" | "approved" | "rejected" | "expired";
type Submission = { id: string; status: Status; rejection_reason: string | null; expires_at: string | null };
type Doc = { id: string; document_type: string; storage_path: string; expires_on: string | null };
type Picked = { uri: string; mime: string; size?: number; base64?: string | null };

const BUCKET = "verification-documents";
const COUNTRY = "KE";

// One capability: add each required document, then submit for review. Everything is checked again
// by the database (row-level security and triggers), so the screen cannot submit an incomplete set.
export default function CapabilityVerification() {
  const c = useColors();
  const { t } = useI18n();
  const v = t.verification;
  const { session, refreshProfile } = useAuth();
  const { capability } = useLocalSearchParams<{ capability: Capability }>();
  const [requirements, setRequirements] = useState<Requirement[] | null>(null);
  const [submission, setSubmission] = useState<Submission | null>(null);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [expiry, setExpiry] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ key: string; message: string } | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    if (!supabase || !session || !capability) return;
    setFailed(false);
    const [req, sub] = await Promise.all([
      supabase
        .from("verification_requirements")
        .select("capability, document_type, label, why, mandatory, has_expiry, sort_order")
        .eq("country_code", COUNTRY)
        .eq("capability", capability)
        .order("sort_order"),
      supabase
        .from("verification_submissions")
        .select("id, status, rejection_reason, expires_at")
        .eq("user_id", session.user.id)
        .eq("country_code", COUNTRY)
        .eq("capability", capability)
        .order("created_at", { ascending: false })
        .limit(1),
    ]);
    if (req.error || sub.error) return setFailed(true);
    const latest = (sub.data?.[0] as Submission | undefined) ?? null;
    let documents: Doc[] = [];
    if (latest) {
      const d = await supabase
        .from("verification_documents")
        .select("id, document_type, storage_path, expires_on")
        .eq("submission_id", latest.id);
      if (d.error) return setFailed(true);
      documents = d.data as Doc[];
    }
    setRequirements(req.data as Requirement[]);
    setSubmission(latest);
    setDocs(documents);
  }, [session, capability]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError({ key, message: e instanceof Error && e.message ? e.message : t.common.error });
    } finally {
      setBusy(null);
    }
  };

  const title = capability && v.capabilities[capability] ? v.capabilities[capability] : v.title;
  const header = <Stack.Screen options={{ title }} />;

  if (!session || !supabase) return <Screen>{header}<Notice>{t.common.signInRequired}</Notice></Screen>;
  if (failed) {
    return (
      <Screen>
        {header}
        <Notice tone="danger">{t.common.error}</Notice>
        <Button label={t.common.retry} onPress={() => void load()} />
      </Screen>
    );
  }
  if (!requirements) return <>{header}<Loading /></>;

  const db = supabase;
  const userId = session.user.id;
  const status = submission?.status;
  const editable = status === "draft";
  const missing = missingRequired(requirements, docs);

  const startDraft = () =>
    run("start", async () => {
      if (status === "rejected" && submission) {
        const { error: e } = await db.from("verification_submissions").update({ status: "draft" }).eq("id", submission.id);
        if (e) throw new Error(e.message);
        return;
      }
      const { error: e } = await db
        .from("verification_submissions")
        .insert({ user_id: userId, country_code: COUNTRY, capability, status: "draft" });
      if (e) throw new Error(e.message);
    });

  const upload = (r: Requirement, source: "camera" | "file") =>
    run(r.document_type, async () => {
      if (!submission) return;
      let expiresOn: string | null = null;
      if (r.has_expiry) {
        expiresOn = parseExpiry(expiry[r.document_type] ?? "");
        if (!expiresOn) throw new Error(v.invalidExpiry);
      }
      const picked = source === "camera" ? await takePhoto(v.cameraDenied) : await chooseFile(v.fileType);
      if (!picked) return;
      if (picked.size && picked.size > MAX_FILE_BYTES) throw new Error(v.fileTooLarge);
      // Camera photos come as base64 from the camera itself; files are read from disk.
      const body = picked.base64 ? base64ToBytes(picked.base64) : new Uint8Array(await (await fetch(picked.uri)).arrayBuffer());
      if (body.byteLength > MAX_FILE_BYTES) throw new Error(v.fileTooLarge);
      if (body.byteLength < MIN_FILE_BYTES) throw new Error(v.fileEmpty);

      const path = storagePath(userId, submission.id, r.document_type, picked.mime);
      const up = await db.storage.from(BUCKET).upload(path, body, { contentType: picked.mime, upsert: false });
      if (up.error) throw new Error(up.error.message);

      const previous = docs.find((d) => d.document_type === r.document_type);
      if (previous) {
        const del = await db.from("verification_documents").delete().eq("id", previous.id);
        if (del.error) {
          await db.storage.from(BUCKET).remove([path]);
          throw new Error(del.error.message);
        }
      }
      const ins = await db
        .from("verification_documents")
        .insert({ submission_id: submission.id, document_type: r.document_type, storage_path: path, expires_on: expiresOn });
      if (ins.error) {
        await db.storage.from(BUCKET).remove([path]);
        throw new Error(ins.error.message);
      }
      if (previous) await db.storage.from(BUCKET).remove([previous.storage_path]);
    });

  const removeDoc = (d: Doc) =>
    run(d.document_type, async () => {
      const del = await db.from("verification_documents").delete().eq("id", d.id);
      if (del.error) throw new Error(del.error.message);
      await db.storage.from(BUCKET).remove([d.storage_path]);
    });

  const openDoc = (d: Doc) =>
    run(d.document_type, async () => {
      const signed = await db.storage.from(BUCKET).createSignedUrl(d.storage_path, 120);
      if (signed.error) throw new Error(signed.error.message);
      await Linking.openURL(signed.data.signedUrl);
    });

  const submit = () =>
    run("submit", async () => {
      if (!submission) return;
      const { error: e } = await db.from("verification_submissions").update({ status: "pending" }).eq("id", submission.id);
      if (e) throw new Error(e.message);
      await refreshProfile();
    });

  return (
    <Screen>
      {header}
      <StatusNotice submission={submission} />
      <Text style={[type.small, { color: c.textMuted, marginBottom: space.lg }]}>{v.privacy}</Text>

      {requirements.map((r) => {
        const doc = docs.find((d) => d.document_type === r.document_type);
        const working = busy === r.document_type;
        return (
          <Card key={r.document_type} style={{ marginBottom: space.md }}>
            <View style={{ flexDirection: "row", alignItems: "flex-start", gap: space.sm }}>
              <Ionicons
                name={doc ? "checkmark-circle" : "ellipse-outline"}
                size={22}
                color={doc ? c.success : c.textMuted}
                accessibilityLabel={doc ? v.added : v.notAdded}
              />
              <View style={{ flex: 1 }}>
                <Text style={[type.subheading, { color: c.text }]}>{r.label}</Text>
                <Text style={[type.caption, { color: c.textMuted }]}>{r.mandatory ? v.required : v.optional}</Text>
                <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>{`${v.why}: ${r.why}`}</Text>
                {doc ? (
                  <Text style={[type.small, { color: c.success, marginTop: space.xs }]}>
                    {doc.expires_on ? `${v.added} · ${v.expires(displayDate(doc.expires_on))}` : v.added}
                  </Text>
                ) : null}
              </View>
            </View>

            {editable ? (
              <View style={{ marginTop: space.md }}>
                {r.has_expiry ? (
                  <Field
                    label={v.expiryLabel}
                    help={v.expiryHelp}
                    placeholder="31/12/2027"
                    keyboardType={Platform.OS === "web" ? "default" : "numbers-and-punctuation"}
                    value={expiry[r.document_type] ?? (doc?.expires_on ? displayDate(doc.expires_on) : "")}
                    onChangeText={(text) => setExpiry((e) => ({ ...e, [r.document_type]: text }))}
                    maxLength={10}
                  />
                ) : null}
                {error?.key === r.document_type ? <Notice tone="danger">{error.message}</Notice> : null}
                {working ? (
                  <Button label={v.uploading} onPress={() => undefined} loading />
                ) : (
                  <View style={{ flexDirection: "row", gap: space.sm }}>
                    <View style={{ flex: 1 }}>
                      <Button variant="secondary" label={v.takePhoto} onPress={() => void upload(r, "camera")} disabled={busy !== null} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Button variant="secondary" label={doc ? v.replace : v.chooseFile} onPress={() => void upload(r, "file")} disabled={busy !== null} />
                    </View>
                  </View>
                )}
                {doc && !working ? (
                  <View style={{ flexDirection: "row", gap: space.sm, marginTop: space.xs }}>
                    <View style={{ flex: 1 }}><Button variant="quiet" label={v.open} onPress={() => void openDoc(doc)} disabled={busy !== null} /></View>
                    <View style={{ flex: 1 }}><Button variant="quiet" label={v.remove} onPress={() => void removeDoc(doc)} disabled={busy !== null} /></View>
                  </View>
                ) : null}
              </View>
            ) : doc ? (
              <View style={{ marginTop: space.sm }}>
                {error?.key === r.document_type ? <Notice tone="danger">{error.message}</Notice> : null}
                <Button variant="quiet" label={v.open} onPress={() => void openDoc(doc)} loading={working} disabled={busy !== null} />
              </View>
            ) : null}
          </Card>
        );
      })}

      {error && (error.key === "start" || error.key === "submit") ? <Notice tone="danger">{error.message}</Notice> : null}

      {!submission || status === "expired" ? (
        <>
          <Text style={[type.small, { color: c.textMuted, marginBottom: space.md }]}>{v.startHint}</Text>
          <Button label={status === "expired" ? v.renew : v.start} onPress={() => void startDraft()} loading={busy === "start"} />
        </>
      ) : status === "rejected" ? (
        <Button label={v.startAgain} onPress={() => void startDraft()} loading={busy === "start"} />
      ) : editable ? (
        <>
          {missing.length > 0 ? (
            <Text style={[type.small, { color: c.textMuted, marginBottom: space.md }]}>{v.stillNeeded(missing.length)}</Text>
          ) : null}
          <Button label={v.submit} onPress={() => void submit()} loading={busy === "submit"} disabled={missing.length > 0 || busy !== null} />
        </>
      ) : null}
    </Screen>
  );
}

function StatusNotice({ submission }: { submission: Submission | null }) {
  const { t } = useI18n();
  const v = t.verification;
  if (!submission) return null;
  switch (submission.status) {
    case "pending":
      return <Notice>{v.pendingNotice}</Notice>;
    case "approved":
      return <Notice>{submission.expires_at ? v.approvedUntil(displayDate(submission.expires_at)) : v.approvedNotice}</Notice>;
    case "rejected":
      return (
        <Notice tone="danger">
          {submission.rejection_reason ? `${v.rejectedNotice} ${v.reason}: ${submission.rejection_reason}` : v.rejectedNotice}
        </Notice>
      );
    case "expired":
      return <Notice tone="warning">{v.expiredNotice}</Notice>;
    default:
      return null;
  }
}

async function takePhoto(deniedMessage: string): Promise<Picked | null> {
  const permission = await ImagePicker.requestCameraPermissionsAsync();
  if (!permission.granted) throw new Error(deniedMessage);
  const result = await ImagePicker.launchCameraAsync({ mediaTypes: ["images"], quality: 0.7, base64: true });
  if (result.canceled || !result.assets?.[0]) return null;
  const a = result.assets[0];
  // With base64 the camera always hands back JPEG data.
  return { uri: a.uri, mime: a.base64 ? "image/jpeg" : acceptedMime(a.mimeType, a.fileName) ?? "image/jpeg", size: a.fileSize, base64: a.base64 };
}

async function chooseFile(wrongTypeMessage: string): Promise<Picked | null> {
  const result = await DocumentPicker.getDocumentAsync({
    type: ["image/jpeg", "image/png", "image/heic", "application/pdf"],
    copyToCacheDirectory: true,
  });
  if (result.canceled || !result.assets?.[0]) return null;
  const a = result.assets[0];
  const mime = acceptedMime(a.mimeType, a.name);
  if (!mime) throw new Error(wrongTypeMessage);
  return { uri: a.uri, mime, size: a.size };
}
