// Shared building blocks. Screens compose these instead of styling from scratch.

import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type TextInputProps } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import Ionicons from "@expo/vector-icons/Ionicons";
import { minTouch, radius, space, type, useColors } from "../theme/tokens";
import type { TrustBadge } from "../auth/AuthProvider";
import { useI18n } from "../i18n";
import { OnlineBar } from "./OnlineBar";
import { UpdateBar } from "./UpdateBar";

export function Screen({ title, children, scroll = true }: { title?: string; children: ReactNode; scroll?: boolean }) {
  const c = useColors();
  const body = (
    <>
      <UpdateBar />
      <OnlineBar />
      {title ? <Text accessibilityRole="header" style={[type.title, { color: c.text, marginBottom: space.lg }]}>{title}</Text> : null}
      {children}
    </>
  );
  return (
    <SafeAreaView edges={["top", "left", "right"]} style={{ flex: 1, backgroundColor: c.background }}>
      {scroll ? (
        <ScrollView contentContainerStyle={styles.screen} keyboardShouldPersistTaps="handled">{body}</ScrollView>
      ) : (
        <View style={[styles.screen, { flex: 1 }]}>{body}</View>
      )}
    </SafeAreaView>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: object }) {
  const c = useColors();
  return <View style={[styles.card, styles.lift, { backgroundColor: c.surface, borderColor: c.border }, style]}>{children}</View>;
}

export function Button({
  label, onPress, variant = "primary", loading = false, disabled = false,
}: { label: string; onPress: () => void; variant?: "primary" | "secondary" | "quiet" | "danger"; loading?: boolean; disabled?: boolean }) {
  const c = useColors();
  const inactive = disabled || loading;
  const bg = variant === "primary" ? c.brand : variant === "danger" ? c.danger : variant === "secondary" ? c.brandSoft : "transparent";
  const fg = variant === "primary" || variant === "danger" ? c.onBrand : c.brand;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: inactive, busy: loading }}
      disabled={inactive}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: bg, opacity: inactive ? 0.55 : pressed ? 0.85 : 1 },
      ]}
    >
      {loading ? <ActivityIndicator color={fg} /> : <Text style={[type.subheading, { color: fg }]}>{label}</Text>}
    </Pressable>
  );
}

export function Field({ label, help, error, ...input }: TextInputProps & { label: string; help?: string; error?: string | null }) {
  const c = useColors();
  return (
    <View style={{ marginBottom: space.lg }}>
      <Text style={[type.small, { color: c.textSoft, marginBottom: space.xs, fontWeight: "600" }]}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={c.textMuted}
        style={[styles.input, type.body, { color: c.text, borderColor: error ? c.danger : c.border, backgroundColor: c.surface }]}
        {...input}
      />
      {error ? (
        <Text accessibilityLiveRegion="polite" style={[type.small, { color: c.danger, marginTop: space.xs }]}>{error}</Text>
      ) : help ? (
        <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>{help}</Text>
      ) : null}
    </View>
  );
}

export function Notice({ tone = "info", children }: { tone?: "info" | "warning" | "danger"; children: ReactNode }) {
  const c = useColors();
  const map = {
    info: { bg: c.brandSoft, fg: c.text, icon: "information-circle-outline" as const },
    warning: { bg: c.warningSoft, fg: c.text, icon: "alert-circle-outline" as const },
    danger: { bg: c.dangerSoft, fg: c.text, icon: "warning-outline" as const },
  }[tone];
  return (
    <View style={[styles.notice, { backgroundColor: map.bg }]} accessibilityRole="alert">
      <Ionicons name={map.icon} size={20} color={map.fg} />
      <Text style={[type.small, { color: map.fg, flex: 1 }]}>{children}</Text>
    </View>
  );
}

export function EmptyState({ icon, title, hint }: { icon: keyof typeof Ionicons.glyphMap; title: string; hint: string }) {
  const c = useColors();
  return (
    <View style={styles.empty}>
      <Ionicons name={icon} size={40} color={c.textMuted} />
      <Text style={[type.subheading, { color: c.text, marginTop: space.md }]}>{title}</Text>
      <Text style={[type.small, { color: c.textMuted, textAlign: "center", marginTop: space.xs }]}>{hint}</Text>
    </View>
  );
}

export function TrustBadgeChip({ badge }: { badge: TrustBadge }) {
  const c = useColors();
  const { t } = useI18n();
  const strong = badge === "provider_verified" || badge === "identity_verified";
  const pending = badge === "provider_pending";
  const bg = strong ? c.successSoft : pending ? c.warningSoft : c.brandSoft;
  const fg = strong ? c.success : pending ? c.warning : c.brand;
  const icon = strong ? "shield-checkmark" : pending ? "time-outline" : "shield-outline";
  return (
    <View style={[styles.chip, { backgroundColor: bg }]} accessibilityLabel={t.badge[badge]}>
      <Ionicons name={icon} size={14} color={fg} />
      <Text style={[type.caption, { color: fg }]}>{t.badge[badge]}</Text>
    </View>
  );
}

export function Row({ icon, label, hint, onPress, right }: {
  icon: keyof typeof Ionicons.glyphMap; label: string; hint?: string; onPress?: () => void; right?: ReactNode;
}) {
  const c = useColors();
  const content = (
    <>
      <Ionicons name={icon} size={22} color={c.brand} />
      <View style={{ flex: 1 }}>
        <Text style={[type.body, { color: c.text }]}>{label}</Text>
        {hint ? <Text style={[type.small, { color: c.textMuted }]}>{hint}</Text> : null}
      </View>
      {right ?? (onPress ? <Ionicons name="chevron-forward" size={20} color={c.textMuted} /> : null)}
    </>
  );
  return onPress ? (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.row, { opacity: pressed ? 0.7 : 1 }]}>
      {content}
    </Pressable>
  ) : (
    <View style={styles.row}>{content}</View>
  );
}

export function Segmented<T extends string>({ options, value, onChange, label }: {
  /** badge: a short note under the label, e.g. "Coming soon"; disabled options can't be chosen. */
  options: { value: T; label: string; badge?: string; disabled?: boolean }[]; value: T; onChange: (v: T) => void; label: string;
}) {
  const c = useColors();
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={[styles.segmented, { backgroundColor: c.border }]}>
      {options.map((o) => {
        const selected = o.value === value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="radio"
            accessibilityState={{ selected, disabled: !!o.disabled }}
            accessibilityHint={o.badge}
            disabled={o.disabled}
            onPress={() => onChange(o.value)}
            style={[styles.segment, selected && { backgroundColor: c.surface }]}
          >
            <Text style={[type.small, { color: o.disabled ? c.textMuted : selected ? c.text : c.textSoft, fontWeight: selected ? "700" : "500" }]}>{o.label}</Text>
            {o.badge ? (
              <Text style={{ fontSize: 10, lineHeight: 13, fontWeight: "700", letterSpacing: 0.6, color: c.brand, textTransform: "uppercase" }}>{o.badge}</Text>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

/** A wrapping row of choices where one is selected (days, seats, vehicle types). */
export function ChipGroup<T extends string | number>({ options, value, onChange, label, scroll = false }: {
  options: { value: T; label: string; disabled?: boolean }[]; value: T | null; onChange: (v: T) => void; label: string;
  /** One row that scrolls sideways, for long lists such as days. */
  scroll?: boolean;
}) {
  const c = useColors();
  return (
    <View style={{ marginBottom: space.lg }}>
      <Text style={[type.small, { color: c.textSoft, marginBottom: space.xs, fontWeight: "600" }]}>{label}</Text>
      <Wrap scroll={scroll} label={label}>
        {options.map((o) => {
          const selected = o.value === value;
          return (
            <Pressable
              key={String(o.value)}
              accessibilityRole="radio"
              accessibilityState={{ selected, disabled: o.disabled }}
              disabled={o.disabled}
              onPress={() => onChange(o.value)}
              style={({ pressed }) => [
                styles.choice,
                {
                  backgroundColor: selected ? c.brand : c.surface,
                  borderColor: selected ? c.brand : c.border,
                  opacity: o.disabled ? 0.4 : pressed ? 0.8 : 1,
                },
              ]}
            >
              <Text style={[type.small, { color: selected ? c.onBrand : c.text, fontWeight: selected ? "700" : "500" }]}>{o.label}</Text>
            </Pressable>
          );
        })}
      </Wrap>
    </View>
  );
}

function Wrap({ scroll, label, children }: { scroll: boolean; label: string; children: ReactNode }) {
  return scroll ? (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} accessibilityRole="radiogroup" accessibilityLabel={label}
      contentContainerStyle={[styles.chips, { flexWrap: "nowrap" }]}>
      {children}
    </ScrollView>
  ) : (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.chips}>{children}</View>
  );
}

/** A small heading above a group of cards or rows. */
export function SectionTitle({ children }: { children: ReactNode }) {
  const c = useColors();
  return <Text accessibilityRole="header" style={[type.subheading, { color: c.text, marginTop: space.lg, marginBottom: space.md }]}>{children}</Text>;
}

export function Loading() {
  const c = useColors();
  return <View style={styles.empty}><ActivityIndicator color={c.brand} /></View>;
}

const styles = StyleSheet.create({
  screen: { padding: space.lg, paddingBottom: space.xxl },
  card: { borderWidth: 1, borderRadius: radius.lg, padding: space.lg },
  lift: { shadowColor: "#0F1729", shadowOpacity: 0.04, shadowRadius: 10, shadowOffset: { width: 0, height: 2 }, elevation: 1 },
  button: { minHeight: minTouch, borderRadius: radius.md, alignItems: "center", justifyContent: "center", paddingHorizontal: space.lg },
  input: { minHeight: minTouch, borderWidth: 1, borderRadius: radius.md, paddingHorizontal: space.md },
  notice: { flexDirection: "row", gap: space.sm, padding: space.md, borderRadius: radius.md, marginBottom: space.lg, alignItems: "flex-start" },
  empty: { alignItems: "center", justifyContent: "center", paddingVertical: space.xxl * 2, paddingHorizontal: space.xl },
  chip: { flexDirection: "row", alignItems: "center", gap: space.xs, alignSelf: "flex-start", paddingHorizontal: space.sm, paddingVertical: space.xs, borderRadius: radius.pill },
  row: { flexDirection: "row", alignItems: "center", gap: space.md, minHeight: minTouch + 8, paddingVertical: space.sm },
  segmented: { flexDirection: "row", borderRadius: radius.pill, padding: 3 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
  choice: { minHeight: 40, borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: space.md, alignItems: "center", justifyContent: "center" },
  segment: { flex: 1, minHeight: 40, alignItems: "center", justifyContent: "center", borderRadius: radius.pill, paddingHorizontal: space.md },
});
