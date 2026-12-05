import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, Card, ChipGroup, Field, Loading, Notice, Screen, Segmented } from "../../components/ui";
import { PlacePicker } from "../../components/PlacePicker";
import { useAuth } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import { supabase } from "../../lib/supabase";
import { usePlaces } from "../../lib/places";
import { currentPosition, watchPosition } from "../../lib/location";
import { formatKenyaDateTime, formatMoney, type Place } from "../../lib/rides";
import { isRestricted } from "../../lib/fees";
import {
  daysLeft, displayPhone, normaliseKenyanMobile, ROAD_HELP_CATEGORIES, ROAD_HELP_ICONS, type MyRoadHelpListing, type RoadHelpCategory,
} from "../../lib/roadHelp";
import { space, type, useColors } from "../../theme/tokens";

type Draft = { id: string | null; category: RoadHelpCategory; name: string; phone: string; phone2: string; spot: Place | null; notes: string; hours: string };
const EMPTY: Draft = { id: null, category: "mechanic", name: "", phone: "", phone2: "", spot: null, notes: "", hours: "" };

// A business's own Road help listings: add or edit, pay KSh 100 for 30 days, and go online so people
// looking for help see where the business is right now.
export default function RoadHelpListings() {
  const c = useColors();
  const { t, language } = useI18n();
  const r = t.roadHelp;
  const { session } = useAuth();
  const { places } = usePlaces();
  const [rows, setRows] = useState<MyRoadHelpListing[] | null>(null);
  const [fee, setFee] = useState(0);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "info" | "danger"; text: string; topUp?: boolean } | null>(null);
  const [online, setOnline] = useState(false);
  const stopWatch = useRef<(() => void) | null>(null);

  const load = useCallback(async () => {
    if (!supabase || !session) return;
    const [mine, acc] = await Promise.all([supabase.rpc("my_road_help_listings"), supabase.rpc("road_help_access").single()]);
    if (mine.error || acc.error) return setMessage({ tone: "danger", text: mine.error?.message || acc.error?.message || t.common.error });
    const list = mine.data as MyRoadHelpListing[];
    setRows(list);
    setOnline(list.some((x) => x.online));
    setFee(Number((acc.data as { listing_fee_minor: number | string }).listing_fee_minor));
    if (list.length === 0) setDraft((d) => d ?? EMPTY);
  }, [session, t]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  // While online and this screen is open, keep the live position fresh.
  useEffect(() => {
    if (!online || !supabase) return;
    let cancelled = false;
    void watchPosition((p) => { void supabase!.rpc("road_help_presence", { p_online: true, p_lat: p.lat, p_lng: p.lng }); }, 30_000, 50)
      .then((stop) => { if (cancelled) stop(); else stopWatch.current = stop; });
    return () => { cancelled = true; stopWatch.current?.(); stopWatch.current = null; };
  }, [online]);

  const goOnline = async (on: boolean) => {
    setMessage(null);
    if (!on) {
      setOnline(false);
      await supabase!.rpc("road_help_presence", { p_online: false });
      return load();
    }
    const p = await currentPosition();
    if (!p) return setMessage({ tone: "danger", text: r.needLocation });
    const { error } = await supabase!.rpc("road_help_presence", { p_online: true, p_lat: p.lat, p_lng: p.lng });
    if (error) return setMessage({ tone: "danger", text: error.message || t.common.error });
    setOnline(true);
  };

  const save = async () => {
    if (!draft) return;
    const e: Record<string, string> = {};
    if (draft.name.trim().length < 2) e.name = r.needName;
    if (!normaliseKenyanMobile(draft.phone)) e.phone = r.phoneInvalid;
    if (draft.phone2.trim() && !normaliseKenyanMobile(draft.phone2)) e.phone2 = r.phoneInvalid;
    if (!draft.spot) e.spot = r.needSpot;
    setErrors(e);
    if (Object.keys(e).length || !draft.spot) return;
    setBusy("save");
    setMessage(null);
    const { error } = await supabase!.rpc("save_road_help_listing", {
      p_id: draft.id, p_category: draft.category, p_name: draft.name.trim(), p_phone: draft.phone, p_phone2: draft.phone2.trim() || null,
      p_location_name: draft.spot.name, p_lat: draft.spot.lat, p_lng: draft.spot.lng, p_notes: draft.notes.trim() || null, p_hours: draft.hours.trim() || null,
    });
    setBusy(null);
    if (error) return setMessage({ tone: "danger", text: error.message || t.common.error });
    setDraft(null);
    await load();
  };

  const pay = async (id: string) => {
    setBusy(`pay-${id}`);
    setMessage(null);
    const { error } = await supabase!.rpc("pay_road_help_listing", { p_id: id });
    setBusy(null);
    if (error) return setMessage({ tone: "danger", text: error.message || t.common.error, topUp: error.hint === "fee_short" });
    await load();
  };

  const remove = async (id: string) => {
    setBusy(`remove-${id}`);
    const { error } = await supabase!.rpc("remove_road_help_listing", { p_id: id });
    setBusy(null);
    if (error) return setMessage({ tone: "danger", text: error.message || t.common.error });
    await load();
  };

  if (!session) {
    return (
      <Screen>
        <Notice>{t.common.signInRequired}</Notice>
        <Button label={t.account.signIn} onPress={() => router.push("/sign-in")} />
      </Screen>
    );
  }
  if (!rows || !places) return <Loading />;
  const money = (m: number) => formatMoney(m, "KES");
  const anyListed = rows.some((x) => (daysLeft(x.paid_until) ?? 0) > 0 && !x.hidden_by_admin);

  return (
    <Screen>
      <Text style={[type.small, { color: c.textSoft, marginBottom: space.lg }]}>{r.businessIntro(money(fee > 0 ? fee : 10000))}</Text>
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
      {message?.topUp ? <Button variant="secondary" label={r.topUp} onPress={() => router.push("/wallet")} /> : null}
      {message && isRestricted(message.text) ? <Button variant="quiet" label={t.standing.seeStanding} onPress={() => router.push("/standing")} /> : null}

      {rows.length ? (
        <Button variant="secondary" label={r.requests.entry} onPress={() => router.push("/road-help/requests")} />
      ) : null}

      {anyListed ? (
        <Card style={{ marginBottom: space.lg }}>
          <Text style={[type.subheading, { color: c.text, marginBottom: space.sm }]}>{r.onlineTitle}</Text>
          <Segmented<"on" | "off"> label={r.onlineTitle} value={online ? "on" : "off"} onChange={(v) => void goOnline(v === "on")}
            options={[{ value: "off", label: r.offline }, { value: "on", label: r.online }]} />
          <Text style={[type.small, { color: c.textMuted, marginTop: space.sm }]}>{r.onlineHint}</Text>
        </Card>
      ) : null}

      {rows.map((x) => {
        const left = daysLeft(x.paid_until);
        const listed = (left ?? 0) > 0;
        return (
          <Card key={x.listing_id} style={{ marginBottom: space.md }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
              <Ionicons name={ROAD_HELP_ICONS[x.category] as keyof typeof Ionicons.glyphMap} size={22} color={c.brand} />
              <Text style={[type.subheading, { color: c.text, flex: 1 }]}>{x.name}</Text>
            </View>
            <Text style={[type.small, { color: c.textSoft, marginTop: space.xs }]}>
              {[r.categories[x.category], x.location_name, displayPhone(x.phone)].join(" · ")}
            </Text>
            <Text style={[type.small, { color: x.hidden_by_admin ? c.danger : listed ? c.success : c.warning, fontWeight: "600", marginTop: space.xs }]}>
              {x.hidden_by_admin ? r.hidden
                : listed ? r.listedUntil(formatKenyaDateTime(x.paid_until!, language).split(",")[0], left!)
                : left === null ? r.notPaid : r.expired}
            </Text>
            <View style={{ marginTop: space.md, gap: space.xs }}>
              {(left ?? 0) <= 35 ? (
                <Button variant={listed ? "secondary" : "primary"} loading={busy === `pay-${x.listing_id}`}
                  label={fee > 0 ? (listed ? r.renew(money(fee)) : r.pay(money(fee))) : r.payNoFee}
                  onPress={() => void pay(x.listing_id)} />
              ) : null}
              <View style={{ flexDirection: "row", gap: space.sm }}>
                <View style={{ flex: 1 }}>
                  <Button variant="quiet" label={r.edit} onPress={() => {
                    setErrors({});
                    setDraft({ id: x.listing_id, category: x.category, name: x.name, phone: displayPhone(x.phone), phone2: x.phone2 ? displayPhone(x.phone2) : "",
                      spot: { id: `spot-${x.listing_id}`, name: x.location_name, region: "", kind: "landmark", lat: x.lat, lng: x.lng }, notes: x.notes ?? "", hours: x.hours ?? "" });
                  }} />
                </View>
                <View style={{ flex: 1 }}>
                  <Button variant="quiet" label={r.remove} loading={busy === `remove-${x.listing_id}`} onPress={() => void remove(x.listing_id)} />
                </View>
              </View>
            </View>
          </Card>
        );
      })}

      {draft ? (
        <Card>
          <ChipGroup<RoadHelpCategory> label={r.kind} value={draft.category} onChange={(v) => setDraft({ ...draft, category: v })}
            options={ROAD_HELP_CATEGORIES.map((k) => ({ value: k, label: r.categories[k] }))} />
          <Field label={r.name} value={draft.name} onChangeText={(v) => setDraft({ ...draft, name: v })} maxLength={80} error={errors.name} />
          <Field label={r.phone} keyboardType="phone-pad" value={draft.phone} onChangeText={(v) => setDraft({ ...draft, phone: v })}
            placeholder="0712 345 678" error={errors.phone} />
          <Field label={r.phone2} keyboardType="phone-pad" value={draft.phone2} onChangeText={(v) => setDraft({ ...draft, phone2: v })} error={errors.phone2} />
          <PlacePicker label={r.spot} value={draft.spot} onChange={(p) => setDraft({ ...draft, spot: p })} places={places} exact />
          {errors.spot && !draft.spot ? <Text style={[type.small, { color: c.danger, marginTop: -space.md, marginBottom: space.md }]}>{errors.spot}</Text> : null}
          <Field label={r.notes} placeholder={r.notesPlaceholder} value={draft.notes} onChangeText={(v) => setDraft({ ...draft, notes: v })} maxLength={200} />
          <Field label={r.hours} placeholder={r.hoursPlaceholder} value={draft.hours} onChangeText={(v) => setDraft({ ...draft, hours: v })} maxLength={60} />
          <Button label={r.save} loading={busy === "save"} onPress={() => void save()} />
          {rows.length ? <Button variant="quiet" label={r.cancel} onPress={() => setDraft(null)} /> : null}
        </Card>
      ) : rows.length < 5 ? (
        <Button variant="secondary" label={r.add} onPress={() => { setErrors({}); setDraft(EMPTY); }} />
      ) : null}
    </Screen>
  );
}
