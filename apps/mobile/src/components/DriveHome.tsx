import { useCallback, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, Card, EmptyState, Loading, Notice, Row, SectionTitle } from "./ui";
import { VehicleArt } from "./VehicleArt";
import { useAuth } from "../auth/AuthProvider";
import { useI18n } from "../i18n";
import { isBackendConfigured, supabase } from "../lib/supabase";
import { formatKenyaDateTime } from "../lib/rides";
import { space, type, useColors } from "../theme/tokens";
import { services } from "../features";

type Status = "draft" | "pending" | "approved" | "rejected" | "expired";
type Journey = {
  id: string; origin_name: string; destination_name: string; departs_at: string; status: "scheduled" | "in_progress";
  seats_total: number; seats_booked: number; seats_held: number;
};
type State =
  | { kind: "loading" }
  | { kind: "failed" }
  | { kind: "unverified"; quickStart: boolean; identity?: Status; driver?: Status; commercial?: Status }
  | { kind: "ready"; share: boolean; onDemand: boolean; online: boolean; vehicles: number; journeys: Journey[];
      quickStart: boolean; fullyCompliant: boolean };
type PilotStatus = { pilot_quick_start: boolean; id_submitted: boolean; id_approved: boolean; fully_compliant: boolean };

/**
 * Drive & Earn home: the verification steps until one way of driving is approved, then on-demand rides
 * (taxi, boda boda, tuk-tuk) and the journeys the driver offers seats on.
 */
export function DriveHome() {
  const c = useColors();
  const { t, language } = useI18n();
  const { session } = useAuth();
  const [state, setState] = useState<State>({ kind: "loading" });

  const load = useCallback(async () => {
    if (!supabase || !session) return;
    const uid = session.user.id;
    const [can, me, pilotRes] = await Promise.all([
      supabase.rpc("can_share_journeys", { p_user: uid }),
      supabase.rpc("my_driver_status"),
      supabase.rpc("my_pilot_status"),
    ]);
    if (can.error || me.error || pilotRes.error) return setState({ kind: "failed" });
    const pilot = (pilotRes.data as PilotStatus[] | null)?.[0];
    const quickStart = !!pilot?.pilot_quick_start;
    const status = (me.data as { can_drive: boolean; online: boolean }[] | null)?.[0];
    const share = !!can.data;
    const onDemand = !!status?.can_drive;
    if (!share && !onDemand) {
      const subs = await supabase
        .from("verification_submissions")
        .select("capability, status")
        .eq("user_id", uid)
        .in("capability", ["identity", "share_private_journeys", "drive_commercial_passengers"])
        .order("created_at", { ascending: false });
      if (subs.error) return setState({ kind: "failed" });
      const latest = (cap: string) => (subs.data as { capability: string; status: Status }[]).find((s) => s.capability === cap)?.status;
      return setState({
        kind: "unverified", quickStart, identity: latest("identity"), driver: latest("share_private_journeys"),
        commercial: latest("drive_commercial_passengers"),
      });
    }
    const [v, j] = await Promise.all([
      supabase.from("vehicles").select("id", { count: "exact", head: true }).eq("owner_id", uid).eq("active", true),
      supabase
        .from("journeys")
        .select("id, origin_name, destination_name, departs_at, status, seats_total, seats_booked, seats_held")
        .eq("driver_id", uid)
        .in("status", ["scheduled", "in_progress"])
        .gt("arrives_at", new Date().toISOString())
        .order("departs_at"),
    ]);
    if (v.error || j.error) return setState({ kind: "failed" });
    setState({
      kind: "ready", share, onDemand, online: !!status?.online, vehicles: v.count ?? 0, journeys: j.data as Journey[],
      quickStart, fullyCompliant: !!pilot?.fully_compliant,
    });
  }, [session]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  if (!session) {
    return (
      <Card>
        <Text style={[type.heading, { color: c.text, marginBottom: space.sm }]}>{t.home.providerTitle}</Text>
        <Text style={[type.body, { color: c.textSoft, marginBottom: space.lg }]}>{t.home.signInToProvide}</Text>
        {isBackendConfigured ? (
          <Button label={t.account.signIn} onPress={() => router.push("/sign-in")} />
        ) : (
          <Notice tone="warning">{t.common.backendMissing}</Notice>
        )}
      </Card>
    );
  }
  if (state.kind === "loading") return <Loading />;
  if (state.kind === "failed") {
    return (
      <>
        <Notice tone="danger">{t.common.error}</Notice>
        <Button label={t.common.retry} onPress={() => void load()} />
      </>
    );
  }

  if (state.kind === "unverified") {
    const step = (label: string, status?: Status) => {
      const done = status === "approved";
      const tone = done ? c.success : status === "rejected" || status === "expired" ? c.danger : status === "pending" ? c.warning : c.textMuted;
      return (
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.md, paddingVertical: space.sm }}>
          <Ionicons name={done ? "checkmark-circle" : status === "pending" ? "time-outline" : "ellipse-outline"} size={22} color={tone} />
          <Text style={[type.body, { color: c.text, flex: 1 }]}>{label}</Text>
          <Text style={[type.caption, { color: tone }]}>{status ? t.verification[status] : t.verification.notStarted}</Text>
        </View>
      );
    };
    return (
      <>
      {state.quickStart && state.identity !== "pending" && state.identity !== "approved" ? (
        <Card style={{ borderColor: c.brand, marginBottom: space.lg }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm, marginBottom: space.sm }}>
            <Text style={[type.heading, { color: c.text, flex: 1 }]}>{t.driveStart.homeTitle}</Text>
            <VehicleArt kind="boda" width={64} />
          </View>
          <Text style={[type.body, { color: c.textSoft, marginBottom: space.md }]}>{t.driveStart.homeBody}</Text>
          <Button label={t.driveStart.homeButton} onPress={() => router.push("/drive/start")} />
        </Card>
      ) : null}
      {/* On quick start the 3 steps above are all it takes; the full checks stay a quiet second option. */}
      {state.quickStart && state.identity !== "pending" && state.identity !== "approved" ? null : <Card>
        <Text style={[type.heading, { color: c.text, marginBottom: space.sm }]}>{t.drive.offerRides}</Text>
        <Text style={[type.body, { color: c.textSoft, marginBottom: space.sm }]}>{t.drive.verifyIntro}</Text>
        <Text style={[type.small, { color: c.textSoft, marginBottom: space.md }]}>{t.drive.chooseWork}</Text>
        {step(t.drive.stepIdentity, state.identity)}
        {step(t.drive.stepDriver, state.driver)}
        {step(t.drive.stepCommercial, state.commercial)}
        <View style={{ marginTop: space.lg }}>
          <Button label={t.drive.continueVerification} onPress={() => router.push("/verification")} />
        </View>
      </Card>}
      </>
    );
  }

  return (
    <>
      <Card style={state.online ? { borderColor: c.success, backgroundColor: c.successSoft } : undefined}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm, marginBottom: space.sm }}>
          <View style={{ flex: 1 }}>
            <Text style={[type.heading, { color: c.text }]}>{t.ondemand.drive}</Text>
            {state.online ? <Text style={[type.caption, { color: c.success, fontWeight: "700", marginTop: 2 }]}>{`● ${t.ondemand.onlineNow}`}</Text> : null}
          </View>
          <VehicleArt kind="boda" width={72} />
        </View>
        <Text style={[type.small, { color: c.textSoft, marginBottom: space.md }]}>
          {state.onDemand ? t.ondemand.driveIntro : t.ondemand.needChecks}
        </Text>
        {state.onDemand && state.fullyCompliant ? (
          <Text style={[type.small, { color: c.success, fontWeight: "600", marginBottom: space.md }]}>{`✓ ${t.drive.fullyCompliant}`}</Text>
        ) : null}
        {state.onDemand && !state.fullyCompliant && state.quickStart ? (
          <View style={{ marginBottom: space.md }}>
            <Notice>{t.drive.quickStartLive}</Notice>
            <Button variant="secondary" label={t.drive.addDocuments}
              onPress={() => router.push({ pathname: "/verification/[capability]", params: { capability: "drive_commercial_passengers" } })} />
          </View>
        ) : null}
        {state.onDemand ? (
          <Button label={state.online ? t.ondemand.requests : t.ondemand.goOnline}
            onPress={() => router.push(state.vehicles ? "/drive/online" : "/drive/vehicles")} />
        ) : (
          <Button variant="secondary" label={t.drive.continueVerification}
            onPress={() => router.push({ pathname: "/verification/[capability]", params: { capability: "drive_commercial_passengers" } })} />
        )}
      </Card>
      <Card style={{ marginTop: space.lg }}>
        <Row icon="car-outline" label={t.drive.vehicles} hint={t.drive.vehiclesHint(state.vehicles)} onPress={() => router.push("/drive/vehicles")} />
        <Row icon="pricetag-outline" label={t.quotes.myPrices} hint={t.quotes.myPricesHint} onPress={() => router.push("/drive/rates")} />
        {services.publicTransport ? <Row icon="bus-outline" label={t.transit.driveTitle} hint={t.transit.driveHint} onPress={() => router.push("/drive/transit")} /> : null}
        {services.cargo ? <Row icon="cube-outline" label={t.cargo.driveTitle} hint={t.cargo.driveHint} onPress={() => router.push("/drive/cargo")} /> : null}
        <Row icon="wallet-outline" label={t.wallet.title} hint={t.wallet.driverHint} onPress={() => router.push("/wallet")} />
        <Row icon="construct-outline" label={t.roadHelp.listYours} hint={t.roadHelp.listYoursHint} onPress={() => router.push("/road-help/listings")} />
      </Card>
      {!state.share ? (
        <Card style={{ marginTop: space.lg }}>
          <Text style={[type.subheading, { color: c.text, marginBottom: space.xs }]}>{t.drive.offerRides}</Text>
          <Text style={[type.small, { color: c.textSoft, marginBottom: space.md }]}>{t.drive.verifyIntro}</Text>
          <Button variant="secondary" label={t.drive.continueVerification} onPress={() => router.push("/verification")} />
        </Card>
      ) : (
        <View style={{ marginTop: space.lg }}>
          <Button label={t.drive.offerJourney} onPress={() => router.push(state.vehicles ? "/drive/publish" : "/drive/vehicles")} />
        </View>
      )}
      {state.share ? <SectionTitle>{t.drive.upcoming}</SectionTitle> : null}
      {!state.share ? null : state.journeys.length === 0 ? (
        <EmptyState icon="navigate-outline" title={t.drive.noJourneys} hint={t.drive.noJourneysHint} />
      ) : (
        state.journeys.map((j) => (
          <Pressable
            key={j.id}
            accessibilityRole="button"
            onPress={() => router.push({ pathname: "/drive/journey/[id]", params: { id: j.id } })}
            style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1, marginBottom: space.md })}
          >
            <Card>
              <Text style={[type.subheading, { color: c.text }]}>{`${j.origin_name} → ${j.destination_name}`}</Text>
              <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>
                {`${formatKenyaDateTime(j.departs_at, language)} · ${t.drive.statuses[j.status]}`}
              </Text>
              <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>{t.drive.seatsSummary(j.seats_booked, j.seats_total)}</Text>
              {j.seats_held > 0 ? (
                <Text style={[type.small, { color: c.warning, fontWeight: "600", marginTop: space.xs }]}>{t.drive.seatsRequested(j.seats_held)}</Text>
              ) : null}
            </Card>
          </Pressable>
        ))
      )}
    </>
  );
}
