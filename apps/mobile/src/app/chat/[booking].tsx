import { useCallback, useEffect, useRef, useState } from "react";
import { FlatList, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { Stack, useFocusEffect, useLocalSearchParams } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, Loading, Notice } from "../../components/ui";
import { useAuth } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import { supabase, uniqueTopic } from "../../lib/supabase";
import { inboxChanged } from "../../lib/inbox";
import { formatKenyaDateTime } from "../../lib/rides";
import { minTouch, radius, space, type, useColors } from "../../theme/tokens";

type Header = { my_role: "driver" | "passenger"; other_name: string; origin_name: string; destination_name: string; departs_at: string; can_send: boolean };
type Message = { id: string; sender_id: string; body: string; created_at: string };

// Chat between a passenger and their driver, tied to one booking. New messages arrive live.
export default function Chat() {
  const c = useColors();
  const { t, language } = useI18n();
  const { session } = useAuth();
  const { booking } = useLocalSearchParams<{ booking: string }>();
  const [header, setHeader] = useState<Header | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [failed, setFailed] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState(false);
  const list = useRef<FlatList<Message>>(null);

  const load = useCallback(async () => {
    if (!supabase || !session || !booking) return;
    setFailed(false);
    const [h, m] = await Promise.all([
      supabase.rpc("booking_chat_header", { p_booking: booking }),
      supabase.from("messages").select("id, sender_id, body, created_at").eq("booking_id", booking).order("created_at"),
    ]);
    const head = (h.data as Header[] | null)?.[0];
    if (h.error || m.error || !head) return setFailed(true);
    setHeader(head);
    setMessages(m.data as Message[]);
    await supabase.rpc("mark_chat_read", { p_booking: booking });
    inboxChanged();
  }, [session, booking]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  // Live updates while the chat is open.
  useEffect(() => {
    if (!supabase || !booking) return;
    const client = supabase;
    const channel = client
      .channel(uniqueTopic(`chat-${booking}`))
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages", filter: `booking_id=eq.${booking}` },
        (payload) => {
          const m = payload.new as Message;
          setMessages((all) => (all.some((x) => x.id === m.id) ? all : [...all, m]));
          if (m.sender_id !== session?.user.id) void client.rpc("mark_chat_read", { p_booking: booking }).then(() => inboxChanged());
        })
      .subscribe();
    return () => { void client.removeChannel(channel); };
  }, [booking, session?.user.id]);

  const send = async () => {
    const body = draft.trim();
    if (!body || !session) return;
    setSending(true);
    setSendError(false);
    const { data, error } = await supabase!
      .from("messages").insert({ booking_id: booking, sender_id: session.user.id, body }).select("id, sender_id, body, created_at").single();
    setSending(false);
    if (error) return setSendError(true);
    setDraft("");
    setMessages((all) => (all.some((x) => x.id === (data as Message).id) ? all : [...all, data as Message]));
  };

  if (!session) return <View style={{ padding: space.lg }}><Notice>{t.common.signInRequired}</Notice></View>;
  if (failed) {
    return (
      <View style={{ padding: space.lg }}>
        <Notice tone="danger">{t.common.error}</Notice>
        <Button label={t.common.retry} onPress={() => void load()} />
      </View>
    );
  }
  if (!header) return <Loading />;

  return (
    <SafeAreaView edges={["bottom", "left", "right"]} style={{ flex: 1, backgroundColor: c.background }}>
      <Stack.Screen options={{ title: header.other_name }} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined} keyboardVerticalOffset={90}>
        <View style={[styles.trip, { borderBottomColor: c.border, backgroundColor: c.surface }]}>
          <Text style={[type.small, { color: c.textSoft }]}>
            {`${header.origin_name} → ${header.destination_name} · ${formatKenyaDateTime(header.departs_at, language)}`}
          </Text>
        </View>
        <FlatList
          ref={list}
          data={messages}
          keyExtractor={(m) => m.id}
          contentContainerStyle={{ padding: space.lg, gap: space.sm, flexGrow: 1 }}
          onContentSizeChange={() => list.current?.scrollToEnd({ animated: false })}
          ListHeaderComponent={<Text style={[type.caption, { color: c.textMuted, textAlign: "center", marginBottom: space.md }]}>{t.chat.safety}</Text>}
          ListEmptyComponent={<Text style={[type.small, { color: c.textMuted, textAlign: "center", marginTop: space.xl }]}>{t.chat.empty}</Text>}
          renderItem={({ item }) => {
            const mine = item.sender_id === session.user.id;
            return (
              <View style={{ alignSelf: mine ? "flex-end" : "flex-start", maxWidth: "82%" }}>
                <View style={[styles.bubble, { backgroundColor: mine ? c.brand : c.surface, borderColor: mine ? c.brand : c.border }]}>
                  <Text style={[type.body, { color: mine ? c.onBrand : c.text }]}>{item.body}</Text>
                </View>
                <Text style={[type.caption, { color: c.textMuted, marginTop: 2, textAlign: mine ? "right" : "left" }]}>
                  {formatKenyaDateTime(item.created_at, language).split(", ")[1]}
                </Text>
              </View>
            );
          }}
        />
        {header.can_send ? (
          <View style={[styles.composer, { borderTopColor: c.border, backgroundColor: c.surface }]}>
            <TextInput
              accessibilityLabel={t.chat.placeholder}
              placeholder={t.chat.placeholder}
              placeholderTextColor={c.textMuted}
              value={draft}
              onChangeText={(v) => { setDraft(v); setSendError(false); }}
              multiline
              maxLength={1000}
              style={[styles.input, type.body, { color: c.text, borderColor: sendError ? c.danger : c.border, backgroundColor: c.background }]}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t.chat.send}
              accessibilityState={{ disabled: !draft.trim() || sending, busy: sending }}
              disabled={!draft.trim() || sending}
              onPress={() => void send()}
              style={({ pressed }) => [styles.send, { backgroundColor: c.brand, opacity: !draft.trim() || sending ? 0.5 : pressed ? 0.85 : 1 }]}
            >
              <Ionicons name="send" size={20} color={c.onBrand} />
            </Pressable>
          </View>
        ) : (
          <View style={{ padding: space.lg }}><Notice>{t.chat.closed}</Notice></View>
        )}
        {sendError ? <Text style={[type.small, { color: c.danger, paddingHorizontal: space.lg, paddingBottom: space.sm }]}>{t.chat.failed}</Text> : null}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  trip: { paddingHorizontal: space.lg, paddingVertical: space.sm, borderBottomWidth: StyleSheet.hairlineWidth },
  bubble: { borderWidth: 1, borderRadius: radius.lg, paddingHorizontal: space.md, paddingVertical: space.sm },
  composer: { flexDirection: "row", alignItems: "flex-end", gap: space.sm, padding: space.md, borderTopWidth: StyleSheet.hairlineWidth },
  input: { flex: 1, minHeight: minTouch, maxHeight: 140, borderWidth: 1, borderRadius: radius.lg, paddingHorizontal: space.md, paddingTop: 12, paddingBottom: 12 },
  send: { width: minTouch, height: minTouch, borderRadius: minTouch / 2, alignItems: "center", justifyContent: "center" },
});
