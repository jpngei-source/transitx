import { useCallback, useEffect, useState } from "react";
import { Linking, Text, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, Card, EmptyState, Loading, Notice, Screen } from "../../components/ui";
import { useAuth } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import { supabase } from "../../lib/supabase";
import { formatDistance, formatMoney } from "../../lib/rides";
import { displayPhone, ROAD_HELP_ICONS, type RoadHelpRequestSeen } from "../../lib/roadHelp";
import { space, type, useColors } from "../../theme/tokens";

// For a business: people near its listings asking for the kind of help it offers. Offer to help; if
// the person chooses you, you see their number. A paid listing matches free; otherwise KSh 20.
export default function RoadHelpRequests() {
  const c = useColors();
  const { t } = useI18n();
  const r = t.roadHelp;
  const q = r.requests;
  const { session } = useAuth();
  const [rows, setRows] = useState<RoadHelpRequestSeen[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "info" | "danger"; text: string; topUp?: boolean } | null>(null);

  const load = useCallback(async () => {
    if (!supabase || !session) return;
    const { data, error } = await supabase.rpc("road_help_requests_near", { p_radius_km: 50 });
    if (error) return setMessage({ tone: "danger", text: error.message || t.common.error });
    setRows((data as RoadHelpRequestSeen[]).map((x) => ({ ...x, match_fee_minor: Number(x.match_fee_minor) }))
      .sort((x, y) => Number(y.my_offer === "accepted") - Number(x.my_offer === "accepted") || x.distance_m - y.distance_m));
  }, [session, t]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));
  useEffect(() => {
    const id = setInterval(() => void load(), 20_000);
    return () => clearInterval(id);
  }, [load]);

  if (!session) {
    return (
      <Screen>
        <Notice>{t.common.signInRequired}</Notice>
        <Button label={t.account.signIn} onPress={() => router.push("/sign-in")} />
      </Screen>
    );
  }
  if (!rows) return <Loading />;

  const act = async (key: string, fn: () => PromiseLike<{ error: { message: string; hint?: string } | null }>) => {
    setBusy(key);
    setMessage(null);
    const { error } = await fn();
    setBusy(null);
    if (error) return setMessage({ tone: "danger", text: error.message || t.common.error, topUp: error.hint === "fee_short" });
    await load();
  };
  const age = (iso: string) => {
    const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
    return m < 60 ? q.minutesAgo(m) : q.hoursAgo(Math.floor(m / 60));
  };

  return (
    <Screen>
      <Text style={[type.small, { color: c.textSoft, marginBottom: space.lg }]}>{q.intro}</Text>
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
      {message?.topUp ? <Button variant="secondary" label={r.topUp} onPress={() => router.push("/wallet")} /> : null}

      {rows.length === 0 ? <EmptyState icon="checkmark-circle-outline" title={q.none} hint={q.noneHint} /> : null}

      {rows.map((x) => {
        const matched = x.my_offer === "accepted";
        const offered = x.my_offer === "offered";
        return (
          <Card key={x.request_id} style={{ marginBottom: space.md }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm }}>
              <Ionicons name={ROAD_HELP_ICONS[x.category] as keyof typeof Ionicons.glyphMap} size={22} color={matched ? c.success : c.brand} />
              <Text style={[type.subheading, { color: c.text, flex: 1 }]}>{q.needs(x.requester_name, r.categories[x.category])}</Text>
              <Text style={[type.small, { color: c.textMuted }]}>{formatDistance(x.distance_m)}</Text>
            </View>
            {x.note ? <Text style={[type.body, { color: c.text, marginTop: space.xs }]}>{`“${x.note}”`}</Text> : null}
            <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>
              {[x.location_name, age(x.created_at), q.forListing(x.listing_name)].filter(Boolean).join(" · ")}
            </Text>

            {matched ? (
              <View style={{ marginTop: space.md, gap: space.xs }}>
                <Text style={[type.small, { color: c.success, fontWeight: "600" }]}>{q.chosen}</Text>
                {x.requester_phone ? (
                  <Button label={`${r.call} ${displayPhone(x.requester_phone)}`} onPress={() => void Linking.openURL(`tel:+${x.requester_phone}`)} />
                ) : null}
                <Button variant="secondary" label={r.directions}
                  onPress={() => void Linking.openURL(`https://www.google.com/maps/dir/?api=1&destination=${x.lat},${x.lng}`)} />
              </View>
            ) : offered ? (
              <View style={{ marginTop: space.md }}>
                <Text style={[type.small, { color: c.success, fontWeight: "600", marginBottom: space.xs }]}>{q.offered}</Text>
                <Button variant="quiet" label={q.withdraw} loading={busy === `w-${x.request_id}`}
                  onPress={() => void act(`w-${x.request_id}`, () => supabase!.rpc("withdraw_road_help_offer", { p_request: x.request_id }))} />
              </View>
            ) : (
              <View style={{ marginTop: space.md }}>
                <Button label={x.match_fee_minor > 0 ? q.offer(formatMoney(x.match_fee_minor, "KES")) : q.offerFree}
                  loading={busy === `o-${x.request_id}`} disabled={busy !== null}
                  onPress={() => void act(`o-${x.request_id}`, () => supabase!.rpc("offer_road_help", { p_request: x.request_id, p_listing: x.listing_id }))} />
                <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>
                  {x.match_fee_minor > 0 ? q.offerHint(formatMoney(x.match_fee_minor, "KES")) : q.offerFreeHint}
                </Text>
              </View>
            )}
          </Card>
        );
      })}
    </Screen>
  );
}
