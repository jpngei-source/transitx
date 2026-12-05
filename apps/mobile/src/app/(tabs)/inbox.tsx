import { useCallback, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, EmptyState, Loading, Notice, Screen } from "../../components/ui";
import { useAuth } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import type { Strings } from "../../i18n/en";
import { isBackendConfigured, supabase } from "../../lib/supabase";
import { inboxChanged } from "../../lib/inbox";
import { openNotice, type Notice as InboxNotice } from "../../lib/noticeRoute";
import { formatKenyaDateTime } from "../../lib/rides";
import { radius, space, type, useColors } from "../../theme/tokens";

type Kind = keyof Strings["inbox"]["kinds"];
type Notification = InboxNotice;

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
    openNotice(n);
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
