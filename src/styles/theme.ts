import { Platform } from "react-native";

/**
 * Layout tokens.
 *
 * Colours live in `styles/themes.ts` and are read at render time through
 * `useTheme()` / `useThemedStyles()`; there is no static colour table any more,
 * so a new theme reaches every surface without a second mapping.
 */
export const THEME = {
  spacing: {
    xs: 4,
    sm: 8,
    md: 12,
    lg: 16,
    xl: 24,
    xxl: 32,
  },
  radii: {
    sm: 6,
    md: 8,
    lg: 12,
    xl: 16,
    full: 9999,
  },
  fonts: {
    sans: Platform.select({ web: "Inter, system-ui, sans-serif", default: "System" }) as string,
    mono: Platform.select({ web: "JetBrains Mono, monospace", default: "Courier" }) as string,
  },
} as const;

export { THEME_NAMES, THEMES, isThemeName } from "./themes";
export type { ThemeColors, ThemeDefinition, ThemeName, ThemePalette } from "./themes";
