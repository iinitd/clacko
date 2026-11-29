import { useColorScheme } from "react-native";
import { usePreferencesStore } from "../stores/preferences-store";

/** The appearance actually in effect, including the in-app override. */
export function useResolvedAppearance(): "light" | "dark" {
  const system = useColorScheme();
  const preference = usePreferencesStore((state) => state.appearance);
  if (preference === "system") return system === "dark" ? "dark" : "light";
  return preference;
}
