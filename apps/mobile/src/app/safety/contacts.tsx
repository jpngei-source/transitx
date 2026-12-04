import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { useFocusEffect } from "expo-router";
import { Button, Card, Field, Loading, Notice, Screen, SectionTitle } from "../../components/ui";
import { useAuth } from "../../auth/AuthProvider";
import { useI18n } from "../../i18n";
import { supabase } from "../../lib/supabase";
import { displayKenyanPhone, toKenyanE164 } from "../../lib/phone";
import { space, type, useColors } from "../../theme/tokens";

type Contact = { id: string; name: string; phone: string };
const MAX = 3;

// Up to three people the SOS screen can text in one tap.
export default function EmergencyContacts() {
  const c = useColors();
  const { t } = useI18n();
  const { session } = useAuth();
  const [contacts, setContacts] = useState<Contact[] | null>(null);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [errors, setErrors] = useState<{ name?: string; phone?: string }>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!supabase || !session) return;
    const { data, error } = await supabase.from("emergency_contacts").select("id, name, phone").order("created_at");
    if (error) return setFailure(t.common.error);
    setContacts(data as Contact[]);
  }, [session, t]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const add = async () => {
    const e164 = toKenyanE164(phone);
    const next = { name: name.trim() ? undefined : t.safety.nameRequired, phone: e164 ? undefined : t.safety.invalidPhone };
    setErrors(next);
    if (next.name || next.phone) return;
    setBusy("add");
    setFailure(null);
    const { error } = await supabase!.from("emergency_contacts").insert({ name: name.trim(), phone: e164!.slice(1) });
    setBusy(null);
    if (error) return setFailure(error.message || t.common.error);
    setName("");
    setPhone("");
    await load();
  };

  const remove = async (id: string) => {
    setBusy(id);
    const { error } = await supabase!.from("emergency_contacts").delete().eq("id", id);
    setBusy(null);
    if (error) return setFailure(error.message || t.common.error);
    await load();
  };

  if (!session) return <Screen><Notice>{t.common.signInRequired}</Notice></Screen>;
  if (!contacts) return failure ? <Screen><Notice tone="danger">{failure}</Notice></Screen> : <Loading />;

  return (
    <Screen>
      <Text style={[type.body, { color: c.textSoft, marginBottom: space.lg }]}>{t.safety.contactsIntro}</Text>
      {contacts.map((k) => (
        <Card key={k.id} style={{ marginBottom: space.md }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.md }}>
            <View style={{ flex: 1 }}>
              <Text style={[type.subheading, { color: c.text }]}>{k.name}</Text>
              <Text style={[type.small, { color: c.textMuted }]}>{displayKenyanPhone(k.phone)}</Text>
            </View>
            <Button variant="quiet" label={t.safety.remove} loading={busy === k.id} disabled={busy !== null} onPress={() => void remove(k.id)} />
          </View>
        </Card>
      ))}
      {failure ? <Notice tone="danger">{failure}</Notice> : null}
      {contacts.length < MAX ? (
        <>
          <SectionTitle>{t.safety.add}</SectionTitle>
          <Field label={t.safety.name} value={name} onChangeText={setName} maxLength={60} error={errors.name} autoComplete="name" />
          <Field label={t.safety.phone} value={phone} onChangeText={setPhone} keyboardType="phone-pad" placeholder="0712 345 678"
            error={errors.phone} autoComplete="tel" />
          <Button label={t.safety.add} loading={busy === "add"} disabled={busy !== null} onPress={() => void add()} />
        </>
      ) : (
        <Notice>{t.safety.full}</Notice>
      )}
    </Screen>
  );
}
