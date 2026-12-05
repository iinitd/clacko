import { useMemo } from "react";
import { Appearance, useColorScheme } from "react-native";
import { usePreferencesStore } from "../stores/preferences-store";
import { THEMES, isThemeName, type ThemeDefinition, type ThemeName } from "./themes";

/** Resolve the preference (or the system) to a concrete theme name. */
export function resolveThemeName(
  preference: string,
  system: string | null | undefined,
): ThemeName {
  if (preference !== "system" && isThemeName(preference)) return preference;
  return system === "dark" ? "dark" : "light";
}

/** The theme in effect, including the in-app override. */
export function useResolvedAppearance(): ThemeName {
  // `useColorScheme` is null until the native value arrives, which painted the
  // first frame with the light palette even on a dark device. Fall back to the
  // value the native side already knows.
  const system = useColorScheme() ?? Appearance.getColorScheme();
  const preference = usePreferencesStore((state) => state.appearance);
  return resolveThemeName(preference, system);
}

/** The full theme definition for the appearance in effect. */
export function useTheme(): ThemeDefinition {
  return THEMES[useResolvedAppearance()];
}

/**
 * Build a StyleSheet (or any style object) from the resolved palette.
 *
 * ```ts
 * const makeStyles = (theme: ThemeDefinition) =>
 *   StyleSheet.create({ title: { color: theme.colors.text } });
 * const styles = useThemedStyles(makeStyles);
 * ```
 *
 * The same factory/theme pair is cached for every instance, so a list of many
 * rows still creates its styles once per theme.
 */
const styleCache = new WeakMap<Function, Map<ThemeName, unknown>>();

export function useThemedStyles<T>(factory: (theme: ThemeDefinition) => T): T {
  const theme = useTheme();
  return useMemo(() => {
    let byTheme = styleCache.get(factory);
    if (!byTheme) {
      byTheme = new Map();
      styleCache.set(factory, byTheme);
    }
    const cached = byTheme.get(theme.name);
    if (cached !== undefined) return cached as T;
    const created = factory(theme);
    byTheme.set(theme.name, created);
    return created;
  }, [factory, theme.name]);
}

export type { ThemeDefinition, ThemeName } from "./themes";
