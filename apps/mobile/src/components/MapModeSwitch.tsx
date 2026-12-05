import { Pressable, StyleSheet, Text, View } from "react-native";
import { useI18n } from "../i18n";
import { MAP_MODES, type MapMode } from "../lib/mapMode";
import { radius, space, type, useColors } from "../theme/tokens";

/** Map, satellite and terrain buttons that sit on top of a map. */
export function MapModeSwitch({ value, onChange }: { value: MapMode; onChange: (m: MapMode) => void }) {
  const c = useColors();
  const { t } = useI18n();
  const m = t.ondemand.map;
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={m.modeLabel} style={[styles.row, { backgroundColor: c.surface, borderColor: c.border }]}>
      {MAP_MODES.map((mode) => {
        const on = mode === value;
        return (
          <Pressable key={mode} accessibilityRole="radio" accessibilityState={{ checked: on }} onPress={() => onChange(mode)} hitSlop={4}
            style={[styles.option, on ? { backgroundColor: c.brand } : null]}>
            <Text style={[type.caption, { color: on ? c.onBrand : c.text, fontWeight: "600" }]}>{m.modes[mode]}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", borderWidth: 1, borderRadius: radius.lg, padding: 2, gap: 2,
    shadowColor: "#000", shadowOpacity: 0.15, shadowRadius: 4, shadowOffset: { width: 0, height: 1 }, elevation: 3 },
  option: { paddingHorizontal: space.sm + 2, paddingVertical: 6, borderRadius: radius.md },
});
