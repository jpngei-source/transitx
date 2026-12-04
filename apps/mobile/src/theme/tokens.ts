// TransitX design tokens. Every screen takes colours, spacing and type from here,
// so the product looks consistent and the brand can change in one place.

import { useColorScheme } from "react-native";

const palette = {
  brand: "#0B5FFF",
  brandDark: "#0A47C2",
  brandSoft: "#E8F0FF",
  ink: "#0F1729",
  inkSoft: "#4A5568",
  inkMuted: "#718096",
  line: "#E2E8F0",
  surface: "#FFFFFF",
  canvas: "#F7F9FC",
  success: "#127A46",
  successSoft: "#E3F5EA",
  warning: "#9A5B00",
  warningSoft: "#FFF4DE",
  danger: "#B42318",
  dangerSoft: "#FDECEA",
};

export type ThemeColors = {
  brand: string;
  brandPressed: string;
  brandSoft: string;
  onBrand: string;
  text: string;
  textSoft: string;
  textMuted: string;
  border: string;
  surface: string;
  background: string;
  success: string;
  successSoft: string;
  warning: string;
  warningSoft: string;
  danger: string;
  dangerSoft: string;
};

export const lightColors: ThemeColors = {
  brand: palette.brand,
  brandPressed: palette.brandDark,
  brandSoft: palette.brandSoft,
  onBrand: "#FFFFFF",
  text: palette.ink,
  textSoft: palette.inkSoft,
  textMuted: palette.inkMuted,
  border: palette.line,
  surface: palette.surface,
  background: palette.canvas,
  success: palette.success,
  successSoft: palette.successSoft,
  warning: palette.warning,
  warningSoft: palette.warningSoft,
  danger: palette.danger,
  dangerSoft: palette.dangerSoft,
};

export const darkColors: ThemeColors = {
  brand: "#5B8DFF",
  brandPressed: "#7AA3FF",
  brandSoft: "#16223D",
  onBrand: "#FFFFFF",
  text: "#F1F4F9",
  textSoft: "#C3CBD8",
  textMuted: "#8E99AB",
  border: "#273246",
  surface: "#141B2B",
  background: "#0B111D",
  success: "#4FCB86",
  successSoft: "#12301F",
  warning: "#F0B44C",
  warningSoft: "#33270F",
  danger: "#FF7A6E",
  dangerSoft: "#3A1714",
};

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32 } as const;
export const radius = { sm: 8, md: 12, lg: 16, xl: 22, pill: 999 } as const;

export const type = {
  title: { fontSize: 26, fontWeight: "700" as const, letterSpacing: -0.3 },
  heading: { fontSize: 20, fontWeight: "700" as const },
  subheading: { fontSize: 16, fontWeight: "600" as const },
  body: { fontSize: 16, fontWeight: "400" as const },
  small: { fontSize: 14, fontWeight: "400" as const },
  caption: { fontSize: 12, fontWeight: "500" as const },
};

/** Minimum touch target, per accessibility guidance (48 dp). */
export const minTouch = 48;

export function useColors(): ThemeColors {
  return useColorScheme() === "dark" ? darkColors : lightColors;
}

export function useIsDark(): boolean {
  return useColorScheme() === "dark";
}

/** A soft lift for cards that float on the page (search bar, service tiles). */
export const shadow = {
  shadowColor: "#0F1729",
  shadowOpacity: 0.08,
  shadowRadius: 14,
  shadowOffset: { width: 0, height: 4 },
  elevation: 3,
} as const;

/** Background tints for each way of travelling, light and dark. */
export const tints = {
  boda: { light: "#FFF0F3", dark: "#2B1820" },
  tuktuk: { light: "#FFF8DB", dark: "#2B2614" },
  taxi: { light: "#EAF1FF", dark: "#16223D" },
  share: { light: "#E6FAF6", dark: "#12302B" },
  bus: { light: "#F2EEFF", dark: "#221B3A" },
  cargo: { light: "#FFF1E6", dark: "#33200F" },
} as const;
