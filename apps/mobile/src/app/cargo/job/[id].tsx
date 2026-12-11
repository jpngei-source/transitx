import { useCallback, useEffect, useState } from "react";
import { Linking, Text, View } from "react-native";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, Card, Field, Loading, Notice, Screen, SectionTitle } from "../../../components/ui";
import { useAuth } from "../../../auth/AuthProvider";
import { useI18n } from "../../../i18n";
import { supabase, uniqueTopic } from "../../../lib/supabase";
import { displayPlate, formatDistance, formatKenyaDateTime, formatMoney } from "../../../lib/rides";
import { displayKenyanPhone } from "../../../lib/phone";
import type { CargoJob, CargoJobStatus } from "../../../lib/cargo";
import { openTripDirections } from "../../../lib/navigation";
import { space, type, useColors } from "../../../theme/tokens";

const STEPS: CargoJobStatus[] = ["agreed", "collected", "delivered"];

// A cargo job after the price is agreed, for both sides: the locked price, both phone numbers, the plate,
// the steps (collected, delivered), cancelling before collection, and rating afterwards.
export default function CargoJobScreen() {
  const c = useColors();
  const { t, language } = useI18n();
  const { session } = useAuth();
  const { id } = useLocalSearchParams<{ id: string }>();
  const [job, setJob] = useState<CargoJob | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState("");

  const load = useCallback(async () => {
    if (!supabase || !session || !id) return;
    const { data, error } = await supabase.rpc("cargo_job_details", { p_job: id });
    const j = (data as CargoJob[] | null)?.[0];
    if (error || !j) return setFailed(true);
    setFailed(false);
    setJob({ ...j, agreed_minor: Number(j.agreed_minor) });
  }, [session, id]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));
  useEffect(() => {
    if (!supabase || !id) return;
    const client = supabase;
    const channel = client.channel(uniqueTopic(`cargo-job-${id}`))
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "cargo_jobs", filter: `id=eq.${id}` }, () => void load())
      .subscribe();
    return () => { void client.removeChannel(channel); };
  }, [id, load]);

  if (!session) return <Screen><Notice>{t.common.signInRequired}</Notice></Screen>;
  if (failed) {
    return (
      <Screen>
        <Notice tone="danger">{t.common.error}</Notice>
        <Button label={t.common.retry} onPress={() => void load()} />
      </Screen>
    );
  }
  if (!job) return <Loading />;

  const s = t.cargo;
  const provider = job.my_role === "provider";
  const cancelled = job.status === "cancelled_by_owner" || job.status === "cancelled_by_provider";
  const other = provider ? { label: s.owner, name: job.owner_name, phone: job.owner_phone } : { label: s.transporter, name: job.provider_name, phone: job.provider_phone };
  const step = STEPS.indexOf(job.status);

  const run = async (key: string, fn: () => PromiseLike<{ error: { message: string } | null }>) => {
    setBusy(key);
    setFailure(null);
    const { error } = await fn();
    setBusy(null);
    if (error) setFailure(error.message || t.common.error);
    await load();
    return !error;
  };

  return (
    <Screen>
      <Card>
        <Text style={[type.small, { color: c.textSoft, fontWeight: "600" }]}>{s.agreedPrice}</Text>
        <Text style={[type.title, { color: c.text, marginTop: space.xs }]}>{formatMoney(job.agreed_minor, job.currency)}</Text>
        <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>{s.payDirect}</Text>
      </Card>

      <Card style={{ marginTop: space.md }}>
        <Text accessibilityRole="header" style={[type.heading, { color: c.text }]}>{`${job.pickup_name} → ${job.dropoff_name}`}</Text>
        <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>
          {[s.types[job.cargo_type], s.tonnes(job.weight_kg), `≈ ${formatDistance(job.distance_m)}`, job.needs_loading ? s.loading : null,
            job.riders > 0 ? s.ridersAlong(job.riders) : null]
            .filter(Boolean).join(" · ")}
        </Text>
        <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>{job.description}</Text>
        {job.pickup_note ? <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>{t.ondemand.note(job.pickup_note)}</Text> : null}
        <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>{s.readyAt(formatKenyaDateTime(job.ready_at, language))}</Text>
      </Card>

      {/* Progress: agreed, collected, delivered. */}
      {cancelled ? (
        <View style={{ marginTop: space.md }}>
          <Notice tone="warning">{s.jobStatuses[job.status]}</Notice>
          {job.cancel_reason ? <Text style={[type.small, { color: c.textSoft, marginTop: -space.sm, marginBottom: space.md }]}>{s.cancelledNote(job.cancel_reason)}</Text> : null}
        </View>
      ) : (
        <View accessibilityRole="progressbar" style={{ flexDirection: "row", gap: space.sm, marginTop: space.lg }}>
          {STEPS.map((st, i) => (
            <View key={st} style={{ flex: 1, alignItems: "center", gap: space.xs }}>
              <Ionicons name={i <= step ? "checkmark-circle" : "ellipse-outline"} size={24} color={i <= step ? c.success : c.textMuted} />
              <Text style={[type.caption, { color: i <= step ? c.text : c.textMuted, textAlign: "center" }]}>{s.jobStatuses[st]}</Text>
            </View>
          ))}
        </View>
      )}

      <SectionTitle>{other.label}</SectionTitle>
      <Card>
        <Text style={[type.subheading, { color: c.text }]}>{other.name}</Text>
        {!provider ? (
          <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>
            {`${job.vehicle} · ${displayPlate(job.plate)}${job.capacity_kg ? ` · ${s.capacity(s.tonnes(job.capacity_kg))}` : ""}`}
          </Text>
        ) : null}
        {other.phone && !cancelled ? (
          <>
            <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>{displayKenyanPhone(other.phone)}</Text>
            <View style={{ marginTop: space.md }}>
              <Button variant="secondary" label={s.call(other.name)} onPress={() => void Linking.openURL(`tel:+${other.phone!.replace(/^\+/, "")}`)} />
            </View>
          </>
        ) : null}
      </Card>

      {failure ? <View style={{ marginTop: space.md }}><Notice tone="danger">{failure}</Notice></View> : null}

      {provider && job.status === "agreed" ? (
        <View style={{ marginTop: space.lg, gap: space.sm }}>
          <Button variant="secondary" label={t.nav.toCollection(job.pickup_name)}
            onPress={() => void openTripDirections("cargo_job", job.job_id, "pickup").then((e) => { if (e) setFailure(e); })} />
          <Button label={s.collected} loading={busy === "collected"}
            onPress={() => void run("collected", () => supabase!.rpc("advance_cargo_job", { p_job: job.job_id, p_to: "collected" }))} />
        </View>
      ) : null}
      {provider && job.status === "collected" ? (
        <View style={{ marginTop: space.lg, gap: space.sm }}>
          <Button variant="secondary" label={t.nav.toDelivery(job.dropoff_name)}
            onPress={() => void openTripDirections("cargo_job", job.job_id, "dropoff").then((e) => { if (e) setFailure(e); })} />
          <Button label={s.delivered} loading={busy === "delivered"}
            onPress={() => void run("delivered", () => supabase!.rpc("advance_cargo_job", { p_job: job.job_id, p_to: "delivered" }))} />
        </View>
      ) : null}

      {job.can_rate ? (
        <View style={{ marginTop: space.lg }}>
          <Button label={s.rate} onPress={() => router.push({ pathname: "/rate/[booking]", params: { booking: job.job_id, cargo: "1", name: other.name } })} />
        </View>
      ) : null}

      {job.status === "agreed" ? (
        cancelling ? (
          <Card style={{ marginTop: space.lg }}>
            <Text style={[type.small, { color: c.textSoft, marginBottom: space.md }]}>{s.cancelHelp}</Text>
            <Field label={s.cancelReason} value={reason} onChangeText={setReason} maxLength={300} />
            <Button variant="danger" label={s.cancelJob} loading={busy === "cancel"}
              onPress={() => void run("cancel", () => supabase!.rpc("cancel_cargo_job", { p_job: job.job_id, p_reason: reason.trim() || null }))} />
            <Button variant="quiet" label={t.quotes.back} onPress={() => setCancelling(false)} />
          </Card>
        ) : (
          <View style={{ marginTop: space.lg }}>
            <Button variant="quiet" label={s.cancelJob} onPress={() => setCancelling(true)} />
          </View>
        )
      ) : null}
    </Screen>
  );
}
