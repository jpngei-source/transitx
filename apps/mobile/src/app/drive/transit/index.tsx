import { useCallback, useState } from "react";
import { TextInput } from "react-native";
import { Pressable, Text, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, Card, EmptyState, Loading, Notice, Screen, SectionTitle } from "../../../components/ui";
import { useAuth } from "../../../auth/AuthProvider";
import { useI18n } from "../../../i18n";
import { supabase } from "../../../lib/supabase";
import { displayPlate, formatKenyaDateTime, formatMoney } from "../../../lib/rides";
import { siteName, type MyDeparture, type MyRoute } from "../../../lib/transit";
import { space, type, useColors } from "../../../theme/tokens";

// The operator's matatu and bus screen: departures with their bookings, and routes with stages and fares.
export default function DriveTransit() {
  const c = useColors();
  const { t, language } = useI18n();
  const { session } = useAuth();
  const [state, setState] = useState<{ checks: boolean; vehicles: number; routes: MyRoute[]; departures: MyDeparture[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "info" | "danger"; text: string } | null>(null);

  const load = useCallback(async () => {
    if (!supabase || !session) return;
    const uid = session.user.id;
    const [checks, v, r, d] = await Promise.all([
      supabase.rpc("can_operate_transit", { p_user: uid }),
      supabase.from("vehicles").select("id", { count: "exact", head: true }).eq("owner_id", uid).eq("active", true).in("category", ["matatu", "bus"]),
      supabase.rpc("my_transit_routes"),
      supabase.rpc("my_transit_departures"),
    ]);
    if (checks.error || v.error || r.error || d.error) return setFailed(true);
    setFailed(false);
    setState({
      checks: checks.data === true, vehicles: v.count ?? 0,
      routes: (r.data as MyRoute[]).map((x) => ({ ...x, min_fare_minor: Number(x.min_fare_minor),
        stops: (x.stops ?? []).map((st) => ({ ...st, fare_minor: Number(st.fare_minor) })) })),
      departures: d.data as MyDeparture[],
    });
  }, [session]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  if (!session) return <Screen><Notice>{t.common.signInRequired}</Notice></Screen>;
  if (failed) {
    return (
      <Screen>
        <Notice tone="danger">{t.common.error}</Notice>
        <Button label={t.common.retry} onPress={() => void load()} />
      </Screen>
    );
  }
  if (!state) return <Loading />;
  const s = t.transit;

  if (!state.checks) {
    return (
      <Screen>
        <Notice>{s.needChecks}</Notice>
        <Button label={t.drive.continueVerification}
          onPress={() => router.push({ pathname: "/verification/[capability]", params: { capability: "operate_public_transport" } })} />
      </Screen>
    );
  }

  const run = async (key: string, fn: () => PromiseLike<{ error: { message: string } | null }>, done?: string) => {
    setBusy(key);
    setMessage(null);
    const { error } = await fn();
    setBusy(null);
    setMessage(error ? { tone: "danger", text: error.message || t.common.error } : done ? { tone: "info", text: done } : null);
    await load();
  };

  return (
    <Screen>
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
      {state.vehicles === 0 ? (
        <>
          <Notice tone="warning">{s.needVehicle}</Notice>
          <Button variant="secondary" label={s.addVehicle} onPress={() => router.push("/drive/vehicles")} />
          <View style={{ height: space.lg }} />
        </>
      ) : null}

      <SectionTitle>{s.departures}</SectionTitle>
      {state.departures.length === 0 ? <EmptyState icon="bus-outline" title={s.noDepartures} hint={s.noDeparturesHint} /> : null}
      {state.departures.map((d) => {
        const live = d.status === "scheduled" || d.status === "departed";
        return (
          <Pressable key={d.departure_id} accessibilityRole="button"
            onPress={() => router.push({ pathname: "/drive/transit/departure/[id]", params: { id: d.departure_id } })}>
            <Card style={{ marginBottom: space.md, opacity: live ? 1 : 0.7 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
                <Ionicons name="bus-outline" size={22} color={c.brand} />
                <Text style={[type.subheading, { color: c.text, flex: 1 }]}>{s.routeLabel(d.route_number, d.route_name)}</Text>
                <Ionicons name="chevron-forward" size={18} color={c.textMuted} />
              </View>
              <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>
                {s.departureLine(formatKenyaDateTime(d.departs_at, language), d.passengers, d.seats_offered)}
              </Text>
              <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>
                {`${s.departureStatuses[d.status]} · ${displayPlate(d.plate)}`}
              </Text>
            </Card>
          </Pressable>
        );
      })}
      <Button label={s.postDeparture} disabled={state.routes.every((r) => !r.active) || state.vehicles === 0}
        onPress={() => router.push("/drive/transit/post")} />

      <SectionTitle>{s.routes}</SectionTitle>
      {state.routes.length === 0 ? <EmptyState icon="git-branch-outline" title={s.noRoutes} hint={s.noRoutesHint} /> : null}
      {state.routes.map((r) => {
        const last = r.stops[r.stops.length - 1];
        return (
          <Card key={r.route_id} style={{ marginBottom: space.md, opacity: r.active ? 1 : 0.7 }}>
            <Text style={[type.subheading, { color: c.text }]}>{s.routeLabel(r.number, r.name)}</Text>
            <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>{s.stagesLine(r.stops.map((x) => x.name))}</Text>
            <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>
              {[s.kinds[r.kind], last ? formatMoney(last.fare_minor, r.currency) : null, s.shortest(formatMoney(r.min_fare_minor, r.currency)),
                s.upcoming(r.upcoming)].filter(Boolean).join(" · ")}
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm, marginTop: space.md }}>
              <Button variant="secondary" label={s.changeFares}
                onPress={() => router.push({ pathname: "/drive/transit/route", params: { id: r.route_id } })} />
              <Button variant="quiet" label={s.returnRoute} loading={busy === `back-${r.route_id}`}
                onPress={() => void run(`back-${r.route_id}`, () => supabase!.rpc("create_return_route", { p_route: r.route_id }), s.returnAdded)} />
              <Button variant="quiet" label={r.active ? s.stopSelling : s.sellAgain} loading={busy === `active-${r.route_id}`}
                onPress={() => void run(`active-${r.route_id}`, () => supabase!.rpc("set_transit_route_active", { p_route: r.route_id, p_active: !r.active }))} />
            </View>
            <BookingLink route={r} onSaved={() => void load()} />
          </Card>
        );
      })}
      <Button variant="secondary" label={s.newRoute} onPress={() => router.push("/drive/transit/route")} />
      {state.routes.some((r) => r.booking_url) ? <LinkClicks /> : null}
    </Screen>
  );
}

/** The operator's own booking website for a route, if they have one. Passengers who open it cost the
 * operator the usual Sojona fee once a day each; the passenger pays nothing. */
function BookingLink({ route, onSaved }: { route: MyRoute; onSaved: () => void }) {
  const c = useColors();
  const { t } = useI18n();
  const s = t.transit;
  const [editing, setEditing] = useState(false);
  const [url, setUrl] = useState(route.booking_url ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (value: string) => {
    setBusy(true);
    setError(null);
    const { error: err } = await supabase!.rpc("set_transit_booking_link", { p_route: route.route_id, p_url: value });
    setBusy(false);
    if (err) return setError(err.message || t.common.error);
    setEditing(false);
    onSaved();
  };
  if (!editing) {
    return (
      <Pressable accessibilityRole="button" onPress={() => { setUrl(route.booking_url ?? "https://"); setEditing(true); }}
        style={{ flexDirection: "row", alignItems: "center", gap: space.xs, marginTop: space.md }} hitSlop={6}>
        <Ionicons name="globe-outline" size={18} color={c.brand} />
        <Text style={[type.small, { color: c.brand, fontWeight: "600", flex: 1 }]}>
          {route.booking_url ? s.linkSet(siteName(route.booking_url)) : s.addLink}
        </Text>
      </Pressable>
    );
  }
  return (
    <View style={{ marginTop: space.md }}>
      <Text style={[type.small, { color: c.textSoft, fontWeight: "600", marginBottom: space.xs }]}>{s.linkLabel}</Text>
      <TextInput accessibilityLabel={s.linkLabel} value={url} onChangeText={setUrl} autoCapitalize="none" autoCorrect={false}
        keyboardType="url" placeholder="https://" placeholderTextColor={c.textMuted} maxLength={300}
        style={[type.body, { color: c.text, borderColor: c.border, borderWidth: 1, borderRadius: 12, paddingHorizontal: space.md, minHeight: 48, backgroundColor: c.surface }]} />
      <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>{s.linkHint}</Text>
      {error ? <Text style={[type.small, { color: c.danger, marginTop: space.xs }]}>{error}</Text> : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm, marginTop: space.sm }}>
        <Button label={s.saveLink} loading={busy} onPress={() => void save(url)} />
        {route.booking_url ? <Button variant="quiet" label={s.removeLink} disabled={busy} onPress={() => void save("")} /> : null}
        <Button variant="quiet" label={s.cancelLinkEdit} disabled={busy} onPress={() => setEditing(false)} />
      </View>
    </View>
  );
}

type Click = { passenger_id: string; name: string; contact: string | null; clicks: number; cost_minor: number; tickets: number; last_opened_at: string; blocked: boolean };

/** Who opened the company's booking links in the last 30 days, so it can block people who keep clicking without buying. */
function LinkClicks() {
  const c = useColors();
  const { t } = useI18n();
  const s = t.transit;
  const [list, setList] = useState<Click[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(async () => {
    const { data, error } = await supabase!.rpc("my_transit_link_clicks", { p_days: 30 });
    setList(error ? [] : (data as Click[]).map((x) => ({ ...x, cost_minor: Number(x.cost_minor) })));
  }, []);
  useFocusEffect(useCallback(() => { void load(); }, [load]));
  const toggle = async (k: Click) => {
    const { data } = await supabase!.auth.getUser();
    const me = data.user?.id;
    if (!me) return;
    setBusy(k.passenger_id);
    if (k.blocked) await supabase!.from("user_blocks").delete().eq("blocker_id", me).eq("blocked_id", k.passenger_id);
    else await supabase!.from("user_blocks").insert({ blocker_id: me, blocked_id: k.passenger_id });
    setBusy(null);
    void load();
  };
  return (
    <>
      <SectionTitle>{s.clicksTitle}</SectionTitle>
      <Text style={[type.small, { color: c.textMuted, marginBottom: space.md }]}>{s.clicksHint}</Text>
      {list === null ? <Text style={[type.small, { color: c.textMuted }]}>{t.common.loading}</Text> : null}
      {list && list.length === 0 ? <Text style={[type.small, { color: c.textMuted }]}>{s.noClicks}</Text> : null}
      {(list ?? []).map((k) => (
        <Card key={k.passenger_id} style={{ marginBottom: space.sm }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
            <View style={{ flex: 1 }}>
              <Text style={[type.subheading, { color: c.text }]}>{[k.name, k.contact].filter(Boolean).join(" · ")}</Text>
              <Text style={[type.small, { color: k.tickets === 0 && k.clicks >= 3 ? c.danger : c.textMuted, marginTop: 2 }]}>
                {s.clickLine(k.clicks, formatMoney(k.cost_minor), k.tickets)}
              </Text>
            </View>
            <Button variant={k.blocked ? "secondary" : "quiet"} label={k.blocked ? s.unblock : s.block} loading={busy === k.passenger_id}
              onPress={() => void toggle(k)} />
          </View>
        </Card>
      ))}
    </>
  );
}
