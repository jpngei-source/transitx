import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { minTouch, radius, space, type, useColors } from "../theme/tokens";

/** A number in one field: type it, or step it down and up with − and +. Always stays between min and max. */
export function NumberStepper({ label, value, onChange, min = 1, max, hint, decreaseLabel, increaseLabel }: {
  label: string; value: number; onChange: (n: number) => void; min?: number; max: number; hint?: string;
  decreaseLabel: string; increaseLabel: string;
}) {
  const c = useColors();
  const [text, setText] = useState(String(value));
  useEffect(() => { setText(String(value)); }, [value]);
  const clamp = (n: number) => Math.min(max, Math.max(min, n));
  const commit = (raw: string) => {
    const n = parseInt(raw.replace(/\D/g, ""), 10);
    const next = Number.isFinite(n) ? clamp(n) : value;
    setText(String(next));
    if (next !== value) onChange(next);
  };
  const step = (by: number) => onChange(clamp(value + by));
  const button = (icon: "remove" | "add", by: number, a11y: string, disabled: boolean) => (
    <Pressable accessibilityRole="button" accessibilityLabel={a11y} accessibilityState={{ disabled }} disabled={disabled}
      onPress={() => step(by)} hitSlop={6}
      style={({ pressed }) => [styles.button, { borderColor: c.border, backgroundColor: c.surface, opacity: disabled ? 0.4 : pressed ? 0.7 : 1 }]}>
      <Ionicons name={icon} size={24} color={c.brand} />
    </Pressable>
  );
  return (
    <View style={{ marginBottom: space.lg }}>
      <Text style={[type.small, { color: c.textSoft, fontWeight: "600", marginBottom: space.xs }]}>{label}</Text>
      <View style={styles.row}>
        {button("remove", -1, decreaseLabel, value <= min)}
        <TextInput accessibilityLabel={label} keyboardType="number-pad" inputMode="numeric" maxLength={2} selectTextOnFocus
          value={text} onChangeText={(v) => setText(v.replace(/\D/g, ""))} onEndEditing={() => commit(text)} onBlur={() => commit(text)}
          style={[styles.input, type.heading, { color: c.text, borderColor: c.brand, backgroundColor: c.surface }]} />
        {button("add", 1, increaseLabel, value >= max)}
      </View>
      {hint ? <Text style={[type.small, { color: c.textMuted, marginTop: space.xs }]}>{hint}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: space.sm },
  button: { width: minTouch + 4, height: minTouch + 4, borderRadius: radius.md, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  input: { width: 80, height: minTouch + 4, borderWidth: 2, borderRadius: radius.md, textAlign: "center" },
});
