import { useState } from "react";
import { Pressable, Text } from "react-native";
import { router } from "expo-router";
import { Button, Field, Notice, Screen } from "../components/ui";
import { PLACEHOLDER_NAME, useAuth } from "../auth/AuthProvider";
import { useI18n } from "../i18n";
import { isBackendConfigured } from "../lib/supabase";
import { displayKenyanPhone, toKenyanE164 } from "../lib/phone";
import { space, type, useColors } from "../theme/tokens";

type Step = "phone" | "code" | "name";

// Sign-up and sign-in are the same flow: phone number, 6-digit code, then a name for new users.
export default function SignIn() {
  const c = useColors();
  const { t } = useI18n();
  const { sendCode, verifyCode, updateProfile } = useAuth();
  const [step, setStep] = useState<Step>("phone");
  const [phoneInput, setPhoneInput] = useState("");
  const [phone, setPhone] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isBackendConfigured) {
    return (
      <Screen>
        <Notice tone="warning">{t.common.backendMissing}</Notice>
      </Screen>
    );
  }

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      const message = e instanceof Error && e.message && e.message !== "backend-missing" ? e.message : t.common.error;
      setError(message);
    } finally {
      setBusy(false);
    }
  };

  const submitPhone = () => {
    const e164 = toKenyanE164(phoneInput);
    if (!e164) return setError(t.signIn.invalidPhone);
    void run(async () => {
      await sendCode(e164);
      setPhone(e164);
      setStep("code");
    });
  };

  const submitCode = () => {
    if (!/^\d{6}$/.test(code)) return setError(t.signIn.invalidCode);
    void run(async () => {
      await verifyCode(phone!, code);
      // New accounts carry the database's placeholder name until the user types one.
      setStep("name");
    });
  };

  const submitName = () => {
    if (!name.trim()) return setError(t.signIn.invalidName);
    void run(async () => {
      await updateProfile({ display_name: name.trim() });
      router.back();
    });
  };

  return (
    <Screen>
      {step === "phone" ? (
        <>
          <Field
            label={t.signIn.phoneLabel}
            placeholder={t.signIn.phonePlaceholder}
            help={t.signIn.phoneHelp}
            error={error}
            value={phoneInput}
            onChangeText={setPhoneInput}
            keyboardType="phone-pad"
            autoComplete="tel"
            textContentType="telephoneNumber"
            onSubmitEditing={submitPhone}
            autoFocus
          />
          <Button label={t.signIn.sendCode} onPress={submitPhone} loading={busy} />
          <Text style={[type.small, { color: c.textMuted, marginTop: space.lg }]}>{t.signIn.terms}</Text>
        </>
      ) : null}

      {step === "code" && phone ? (
        <>
          <Field
            label={t.signIn.codeLabel}
            help={t.signIn.codeHelp(displayKenyanPhone(phone))}
            error={error}
            value={code}
            onChangeText={(v) => setCode(v.replace(/\D/g, "").slice(0, 6))}
            keyboardType="number-pad"
            autoComplete="sms-otp"
            textContentType="oneTimeCode"
            onSubmitEditing={submitCode}
            autoFocus
          />
          <Button label={t.signIn.verify} onPress={submitCode} loading={busy} />
          <Pressable
            accessibilityRole="button"
            onPress={() => { setStep("phone"); setCode(""); setError(null); }}
            style={{ marginTop: space.lg, minHeight: 48, justifyContent: "center", alignItems: "center" }}
          >
            <Text style={[type.body, { color: c.brand }]}>{t.signIn.changeNumber}</Text>
          </Pressable>
        </>
      ) : null}

      {step === "name" ? (
        <NameStep
          name={name}
          setName={setName}
          error={error}
          busy={busy}
          onSubmit={submitName}
        />
      ) : null}
    </Screen>
  );
}

function NameStep({ name, setName, error, busy, onSubmit }: {
  name: string; setName: (v: string) => void; error: string | null; busy: boolean; onSubmit: () => void;
}) {
  const { t } = useI18n();
  const { profile } = useAuth();
  // Returning users already have a name: skip straight back.
  if (profile && profile.display_name !== PLACEHOLDER_NAME) {
    router.back();
    return null;
  }
  return (
    <>
      <Field
        label={t.signIn.nameLabel}
        help={t.signIn.nameHelp}
        error={error}
        value={name}
        onChangeText={setName}
        autoComplete="name"
        textContentType="name"
        maxLength={80}
        onSubmitEditing={onSubmit}
        autoFocus
      />
      <Button label={t.signIn.finish} onPress={onSubmit} loading={busy} />
    </>
  );
}
