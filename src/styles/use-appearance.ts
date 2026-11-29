import { Appearance, useColorScheme } from "react-native";
import { usePreferencesStore } from "../stores/preferences-store";

/** The appearance actually in effect, including the in-app override. */
export function useResolvedAppearance(): "light" | "dark" {
  // `useColorScheme` is null until the native value arrives, which painted the
  // first frame with the light palette even on a dark device. Fall back to the
  // value the native side already knows.
  const system = useColorScheme() ?? Appearance.getColorScheme();
  const preference = usePreferencesStore((state) => state.appearance);
  if (preference === "system") return system === "dark" ? "dark" : "light";
  return preference;
}
