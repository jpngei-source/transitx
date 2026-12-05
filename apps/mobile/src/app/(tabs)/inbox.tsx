import { useCallback, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, EmptyState, Loading, Notice, Screen } from "../../components/ui";
import { useAuth } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import type { NoticeData, Strings } from "../../i18n/en";
import { isBackendConfigured, supabase } from "../../lib/supabase";
import { inboxChanged } from "../../lib/inbox";
import { formatKenyaDateTime } from "../../lib/rides";
import { radius, space, type, useColors } from "../../theme/tokens";

type Kind = keyof Strings["inbox"]["kinds"];
type Notification = { id: string; kind: Kind; booking_id: string | null; journey_id: string | null; ride_id: string | null; data: NoticeData; read_at: string | null; created_at: string };

const ICONS: Record<Kind, keyof typeof Ionicons.glyphMap> = {
  booking_requested: "hand-left-outline",
  booking_confirmed: "checkmark-circle-outline",
  booking_declined: "close-circle-outline",
  booking_expired: "time-outline",
  booking_cancelled_by_passenger: "remove-circle-outline",
  booking_cancelled_by_driver: "remove-circle-outline",
  new_message: "chatbubble-ellipses-outline",
  trip_started: "navigate-outline",
  trip_completed: "star-outline",
  sos_raised: "warning-outline",
  ride_requested: "flash-outline",
  ride_accepted: "checkmark-circle-outline",
  ride_arrived: "location-outline",
  ride_completed: "star-outline",
  ride_cancelled_by_passenger: "remove-circle-outline",
  ride_driver_cancelled: "refresh-circle-outline",
  wallet_credited: "wallet-outline",
  topup_rejected: "close-circle-outline",
  fee_refunded: "arrow-undo-outline",
  quote_requested: "pricetags-outline",
  quote_received: "pricetag-outline",
  quote_countered: "swap-horizontal-outline",
  quote_agreed: "checkmark-done-outline",
  quote_message: "chatbubble-ellipses-outline",
  seat_price_offered: "swap-horizontal-outline",
  account_warning: "alert-circle-outline",
  account_restricted: "lock-closed-outline",
  account_case_closed: "checkmark-circle-outline",
  appeal_decided: "document-text-outline",
  cargo_requested: "cube-outline",
  cargo_quote_received: "pricetag-outline",
  cargo_countered: "swap-horizontal-outline",
  cargo_agreed: "checkmark-done-outline",
  cargo_message: "chatbubble-ellipses-outline",
  cargo_collected: "navigate-outline",
  cargo_delivered: "star-outline",
  cargo_cancelled: "remove-circle-outline",
  transit_booked: "bus-outline",
  transit_booking_cancelled: "remove-circle-outline",
  transit_cancelled: "close-circle-outline",
  road_help_requested: "construct-outline", road_help_offered: "hand-right-outline", road_help_matched: "call-outline",
};

// Booking and ride updates and new messages, newest first. Tapping one opens what it is about.
export default function Inbox() {
  const c = useColors();
  const { t, language } = useI18n();
  const { session } = useAuth();
  const [items, setItems] = useState<Notification[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    if (!supabase || !session) return;
    setFailed(false);
    const { data, error } = await supabase
      .from("notifications")
      .select("id, kind, booking_id, journey_id, ride_id, data, read_at, created_at")
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) return setFailed(true);
    setItems(data as Notification[]);
  }, [session]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const markRead = async (ids: string[] | null) => {
    await supabase!.rpc("mark_notifications_read", { p_ids: ids });
    inboxChanged();
    await load();
  };

  const open = (n: Notification) => {
    if (!n.read_at) void markRead([n.id]);
    if (n.kind === "road_help_requested" || n.kind === "road_help_matched") {
      router.push("/road-help/requests");
    } else if (n.kind === "road_help_offered") {
      router.push("/road-help/ask");
    } else if (n.kind === "wallet_credited" || n.kind === "fee_refunded" || n.kind === "topup_rejected") {
      router.push("/wallet");
    } else if ((n.kind === "transit_booked" || n.kind === "transit_booking_cancelled") && n.data.departure_id) {
      router.push({ pathname: "/drive/transit/departure/[id]", params: { id: n.data.departure_id } });
    } else if (n.kind === "transit_cancelled" && n.data.transit_booking_id) {
      router.push({ pathname: "/transit/ticket/[id]", params: { id: n.data.transit_booking_id } });
    } else if (n.kind === "cargo_message" && n.data.cargo_quote_id) {
      router.push({ pathname: "/quote-chat/[quote]", params: { quote: n.data.cargo_quote_id, kind: "cargo",
        name: (n.data.to === "provider" ? n.data.owner_name : n.data.provider_name) ?? "" } });
    } else if (n.kind === "cargo_requested" || (n.kind === "cargo_countered" && n.data.to === "provider")) {
      router.push("/drive/cargo");
    } else if (n.kind.startsWith("cargo_") && n.data.cargo_job_id) {
      router.push({ pathname: "/cargo/job/[id]", params: { id: n.data.cargo_job_id } });
    } else if (n.kind.startsWith("cargo_") && n.data.cargo_request_id) {
      router.push({ pathname: "/cargo/[id]", params: { id: n.data.cargo_request_id } });
    } else if (n.kind === "account_warning" || n.kind === "account_restricted" || n.kind === "account_case_closed" || n.kind === "appeal_decided") {
      router.push("/standing");
    } else if (n.kind === "quote_message" && n.data.quote_id) {
      router.push({ pathname: "/quote-chat/[quote]", params: { quote: n.data.quote_id,
        name: (n.data.to === "driver" ? n.data.passenger_name : n.data.driver_name) ?? "" } });
    } else if (n.kind === "quote_agreed" && n.ride_id) {
      router.push({ pathname: "/ride/[id]", params: { id: n.ride_id } });
    } else if (n.kind === "quote_requested" || (n.data.to === "driver" && (n.kind === "quote_countered"))) {
      router.push("/drive/online");
    } else if ((n.kind === "quote_received" || n.kind === "quote_countered") && n.data.request_id) {
      router.push({ pathname: "/quotes/[id]", params: { id: n.data.request_id } });
    } else if (n.kind === "ride_requested") {
      router.push("/drive/online");
    } else if (n.kind === "ride_completed" && n.ride_id) {
      router.push({ pathname: "/rate/[booking]", params: { booking: n.ride_id, ride: "1", name: n.data.driver_name ?? "" } });
    } else if (n.ride_id) {
      router.push({ pathname: "/ride/[id]", params: { id: n.ride_id } });
    } else if (n.kind === "new_message" && n.booking_id) {
      router.push({ pathname: "/chat/[booking]", params: { booking: n.booking_id } });
    } else if (n.kind === "trip_completed") {
      if (n.data.to === "passenger" && n.booking_id) {
        router.push({ pathname: "/rate/[booking]", params: { booking: n.booking_id, name: n.data.driver_name ?? "" } });
      } else router.push("/trips");
    } else if (n.kind === "sos_raised") {
      // Handled by the safety team in the admin site.
    } else if (n.journey_id) {
      router.push(n.data.to === "driver"
        ? { pathname: "/drive/journey/[id]", params: { id: n.journey_id } }
        : { pathname: "/travel/ride/[id]", params: { id: n.journey_id } });
    }
  };

  if (!session) {
    return (
      <Screen title={t.inbox.title}>
        <EmptyState icon="chatbubbles-outline" title={t.inbox.empty} hint={t.inbox.emptyHint} />
        {isBackendConfigured ? <Button label={t.account.signIn} onPress={() => router.push("/sign-in")} /> : null}
      </Screen>
    );
  }
  if (failed) {
    return (
      <Screen title={t.inbox.title}>
        <Notice tone="danger">{t.common.error}</Notice>
        <Button label={t.common.retry} onPress={() => void load()} />
      </Screen>
    );
  }
  if (!items) return <Loading />;

  const unread = items.filter((n) => !n.read_at).length;

  return (
    <Screen title={t.inbox.title}>
      {items.length === 0 ? (
        <EmptyState icon="chatbubbles-outline" title={t.inbox.empty} hint={t.inbox.emptyHint} />
      ) : (
        <>
          {unread > 0 ? (
            <View style={{ alignItems: "flex-end", marginTop: -space.md, marginBottom: space.sm }}>
              <Button variant="quiet" label={t.inbox.markAllRead} onPress={() => void markRead(null)} />
            </View>
          ) : null}
          {items.map((n) => (
            <Pressable
              key={n.id}
              accessibilityRole="button"
              accessibilityLabel={`${n.read_at ? "" : `${t.inbox.unread}. `}${t.inbox.kinds[n.kind](n.data)}`}
              onPress={() => open(n)}
              style={({ pressed }) => ({
                flexDirection: "row", gap: space.md, padding: space.md, marginBottom: space.sm, borderRadius: radius.md,
                backgroundColor: n.read_at ? "transparent" : c.brandSoft, opacity: pressed ? 0.8 : 1,
              })}
            >
              <Ionicons name={ICONS[n.kind]} size={22} color={c.brand} style={{ marginTop: 2 }} />
              <View style={{ flex: 1 }}>
                <Text style={[type.body, { color: c.text, fontWeight: n.read_at ? "400" : "600" }]}>{t.inbox.kinds[n.kind](n.data)}</Text>
                <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>
                  {`${n.data.origin ?? ""}${n.data.destination ? ` → ${n.data.destination}` : ""} · ${formatKenyaDateTime(n.created_at, language)}`}
                </Text>
              </View>
              {!n.read_at ? <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: c.brand, marginTop: 8 }} /> : null}
            </Pressable>
          ))}
        </>
      )}
    </Screen>
  );
}
