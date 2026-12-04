import { View } from "react-native";
import { SvgXml } from "react-native-svg";
import type { VehicleClass } from "../i18n/en";
import { ART, type ArtKind } from "./art";

/** The illustration for each on-demand vehicle type. */
export const CLASS_ART: Record<VehicleClass, ArtKind> = { car: "taxi", motorbike: "boda", tuktuk: "tuktuk" };

/** A vehicle illustration at the given width (height follows the 3:2 artwork). Decorative: hidden from screen readers. */
export function VehicleArt({ kind, width, dim = false }: { kind: ArtKind; width: number; dim?: boolean }) {
  return (
    <View accessible={false} importantForAccessibility="no-hide-descendants" style={{ width, height: (width * 2) / 3, opacity: dim ? 0.45 : 1 }}>
      <SvgXml xml={ART[kind]} width={width} height={(width * 2) / 3} />
    </View>
  );
}
