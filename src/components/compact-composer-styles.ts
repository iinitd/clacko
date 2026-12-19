import { StyleSheet } from "react-native";
import { THEME } from "../styles/theme";
import { useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

// Shared mobile composer geometry. The document and agent inputs have different
// behavior, but their core field should read as the same control.
export const COMPACT_COMPOSER_ICON_SIZE = 15;

export const makeCompactComposerStyles = (theme: ThemeDefinition) => StyleSheet.create({
  pill: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 44,
    paddingLeft: THEME.spacing.md,
    paddingRight: 8,
    paddingVertical: 2,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "transparent",
    borderRadius: THEME.radii.full,
    backgroundColor: theme.colors.surface,
  },
  input: {
    flex: 1,
    minHeight: 38,
    paddingHorizontal: 4,
    paddingVertical: 9,
    fontSize: 16,
    lineHeight: 22,
    textAlignVertical: "center",
    color: theme.colors.text,
  },
  send: {
    width: 27,
    height: 27,
    marginLeft: 6,
    borderRadius: 13.5,
    overflow: "hidden",
    backgroundColor: theme.colors.signature,
  },
  sendInner: {
    width: 27,
    height: 27,
    alignItems: "center",
    justifyContent: "center",
  },
  sendDisabled: {
    backgroundColor: theme.colors.ripple,
  },
});

/** The shared composer geometry, resolved for the theme in effect. */
export function useCompactComposerStyles() {
  return useThemedStyles(makeCompactComposerStyles);
}
