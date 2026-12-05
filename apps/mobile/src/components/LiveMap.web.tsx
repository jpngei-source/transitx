import { Text, View } from "react-native";
import { useI18n } from "../i18n";
import type { Point } from "../lib/location";
import { summariseDrivers, type NearDriver } from "../lib/ondemand";
import { space, type, useColors } from "../theme/tokens";

/** The web preview has no native map: show the same counts as text. */
export function LiveMap({ drivers, showSummary = true }: {
  center: Point; drivers?: NearDriver[] | null; pickup?: Point | null; dropoff?: Point | null; myDriver?: (Point & { label?: string }) | null;
  height?: number; showSummary?: boolean;
}) {
  const c = useColors();
  const { t } = useI18n();
  const m = t.ondemand.map;
  const sum = summariseDrivers(drivers ?? []);
  if (!showSummary) return null;
  return (
    <View style={{ marginBottom: space.lg }}>
      <Text style={[type.small, { color: c.textSoft }]}>
        {!drivers ? m.loading : sum.total === 0 ? m.none : m.summary(sum.total, sum.free, sum.moving, sum.busy)}
      </Text>
    </View>
  );
}
