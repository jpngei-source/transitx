import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { router } from "expo-router";
import { Button, Field, Notice, Screen, Segmented } from "../components/ui";
import { codeChannels, CodeError, PLACEHOLDER_NAME, useAuth, type CodeChannel } from "../auth/AuthProvider";
import { useI18n } from "../i18n";
import { isBackendConfigured } from "../lib/supabase";
import { toKenyanE164 } from "../lib/phone";
import { space, type, useColors } from "../theme/tokens";

type Step = "contact" | "code" | "name";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

// Sign-up and sign-in are the same flow: email or phone, a 6-digit code, then a name for new users.
// Email is offered first because it costs nothing to send; SMS is there for anyone who prefers it.
export default function SignIn() {
  const c = useColors();
  const { t } = useI18n();
  const { sendCode, verifyCode, updateProfile } = useAuth();
  const [step, setStep] = useState<Step>("contact");
  const [channel, setChannel] = useState<CodeChannel>("email");
  const [emailInput, setEmailInput] = useState("");
  const [phoneInput, setPhoneInput] = useState("");
  const [destination, setDestination] = useState<string | null>(null);
  const [sent, setSent] = useState<{ to: string; minutes: number } | null>(null);
  const [resendAt, setResendAt] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  // SMS shows as "Coming soon" until an administrator switches it on.
  const [available, setAvailable] = useState<Record<CodeChannel, boolean>>({ email: true, sms: false });

  useEffect(() => {
    let active = true;
    void codeChannels().then((a) => {
      if (!active) return;
      setAvailable(a);
      if (!a.email && a.sms) setChannel("sms");
    });
    return () => { active = false; };
  }, []);

  // Ticks once a second while the resend countdown runs.
  useEffect(() => {
    if (step !== "code" || resendAt <= Date.now()) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [step, resendAt]);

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
    setInfo(null);
    try {
      await fn();
    } catch (e) {
      if (e instanceof CodeError) {
        if (e.retryAfter) setResendAt(Date.now() + e.retryAfter * 1000);
        setError(e.message || t.common.error);
      } else {
        const message = e instanceof Error && e.message && e.message !== "backend-missing" ? e.message : t.common.error;
        setError(message);
      }
    } finally {
      setBusy(false);
    }
  };

  const send = (to: string, again = false) =>
    run(async () => {
      const r = await sendCode(channel, to);
      setDestination(to);
      setSent({ to: r.sentTo, minutes: Math.max(1, Math.round(r.expiresIn / 60)) });
      setResendAt(Date.now() + r.resendIn * 1000);
      setNow(Date.now());
      setCode("");
      setStep("code");
      if (again) setInfo(t.signIn.resent);
    });

  const submitContact = () => {
    if (channel === "email") {
      const email = emailInput.trim().toLowerCase();
      if (!EMAIL.test(email)) return setError(t.signIn.invalidEmail);
      void send(email);
    } else {
      const e164 = toKenyanE164(phoneInput);
      if (!e164) return setError(t.signIn.invalidPhone);
      void send(e164);
    }
  };

  const submitCode = () => {
    if (!/^\d{6}$/.test(code)) return setError(t.signIn.invalidCode);
    void run(async () => {
      await verifyCode(channel, destination!, code);
      // New accounts carry the database's placeholder name until the user types one.
      setStep("name");
    });
  };

  const submitName = () => {
    if (!name.trim()) return setError(t.signIn.invalidName);
    void run(async () => {
      await updateProfile({ display_name: name.trim() });
      leaveSignIn();
    });
  };

  const backToContact = (next: CodeChannel = channel) => {
    setChannel(next);
    setStep("contact");
    setCode("");
    setError(null);
    setInfo(null);
  };

  const wait = Math.max(0, Math.ceil((resendAt - now) / 1000));

  return (
    <Screen>
      {step === "contact" ? (
        <>
          <View style={{ marginBottom: space.lg }}>
            <Text style={[type.small, { color: c.textSoft, marginBottom: space.xs, fontWeight: "600" }]}>{t.signIn.howLabel}</Text>
            <Segmented
              label={t.signIn.howLabel}
              value={channel}
              onChange={(v) => { setChannel(v); setError(null); }}
              options={[
                { value: "email", label: t.signIn.channels.email, disabled: !available.email, badge: available.email ? undefined : t.signIn.comingSoon },
                { value: "sms", label: t.signIn.channels.sms, disabled: !available.sms, badge: available.sms ? undefined : t.signIn.comingSoon },
              ]}
            />
          </View>
          {channel === "email" ? (
            <Field
              key="email"
              label={t.signIn.emailLabel}
              placeholder={t.signIn.emailPlaceholder}
              help={t.signIn.emailHelp}
              error={error}
              value={emailInput}
              onChangeText={setEmailInput}
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="email"
              textContentType="emailAddress"
              onSubmitEditing={submitContact}
              autoFocus
            />
          ) : (
            <Field
              key="sms"
              label={t.signIn.phoneLabel}
              placeholder={t.signIn.phonePlaceholder}
              help={t.signIn.phoneHelp}
              error={error}
              value={phoneInput}
              onChangeText={setPhoneInput}
              keyboardType="phone-pad"
              autoComplete="tel"
              textContentType="telephoneNumber"
              onSubmitEditing={submitContact}
              autoFocus
            />
          )}
          <Button label={t.signIn.sendCode} onPress={submitContact} loading={busy} />
          <Text style={[type.small, { color: c.textMuted, marginTop: space.lg }]}>{t.signIn.terms}</Text>
        </>
      ) : null}

      {step === "code" && destination && sent ? (
        <>
          {info ? <Notice>{info}</Notice> : null}
          <Field
            label={t.signIn.codeLabel}
            help={t.signIn.codeHelp(sent.to, sent.minutes)}
            error={error}
            value={code}
            onChangeText={(v) => setCode(v.replace(/\D/g, "").slice(0, 6))}
            keyboardType="number-pad"
            autoComplete={channel === "sms" ? "sms-otp" : "one-time-code"}
            textContentType="oneTimeCode"
            onSubmitEditing={submitCode}
            autoFocus
          />
          <Button label={t.signIn.verify} onPress={submitCode} loading={busy} />
          <LinkButton
            label={wait > 0 ? t.signIn.resendIn(wait) : t.signIn.resend}
            disabled={wait > 0 || busy}
            onPress={() => void send(destination, true)}
          />
          <LinkButton
            label={channel === "email" ? t.signIn.changeEmail : t.signIn.changeNumber}
            onPress={() => backToContact()}
          />
          {available[channel === "email" ? "sms" : "email"] ? (
            <LinkButton
              label={channel === "email" ? t.signIn.useSms : t.signIn.useEmail}
              onPress={() => backToContact(channel === "email" ? "sms" : "email")}
            />
          ) : null}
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

// Back to wherever sign-in was opened from, or Home when the app was opened straight onto it.
function leaveSignIn() {
  if (router.canGoBack()) router.back();
  else router.replace("/");
}

function LinkButton({ label, onPress, disabled = false }: { label: string; onPress: () => void; disabled?: boolean }) {
  const c = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={{ marginTop: space.sm, minHeight: 48, justifyContent: "center", alignItems: "center" }}
    >
      <Text style={[type.body, { color: disabled ? c.textMuted : c.brand }]}>{label}</Text>
    </Pressable>
  );
}

function NameStep({ name, setName, error, busy, onSubmit }: {
  name: string; setName: (v: string) => void; error: string | null; busy: boolean; onSubmit: () => void;
}) {
  const { t } = useI18n();
  const { profile } = useAuth();
  // Returning users already have a name: leave sign-in once it has loaded. This runs after
  // rendering, because navigating while React is still drawing the screen is an error.
  const named = !!profile && profile.display_name !== PLACEHOLDER_NAME;
  useEffect(() => { if (named) leaveSignIn(); }, [named]);
  if (named) return null;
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
