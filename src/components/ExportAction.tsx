import { Text, StyleSheet, type StyleProp, type ViewStyle } from "react-native";
import { PressableRow } from "./PressableRow";
import { useI18n } from "../i18n";
import { THEME } from "../styles/theme";
import { useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

/**
 * The single entry point into the export sheet. Both the document panel and the
 * web-preview header use this pill; the sheet itself owns the long-vs-split
 * choice and the save to Photos.
 */
export function ExportAction({
  onPress,
  disabled = false,
  style,
  label,
  accessibilityLabel,
}: {
  onPress: () => void;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  /** Overrides the pill's copy; the sheet itself keeps the export wording. */
  label?: string;
  accessibilityLabel?: string;
}) {
  const styles = useThemedStyles(makeStyles);
  const { t } = useI18n();
  return (
    <PressableRow
      style={[styles.pill, disabled && styles.pillDisabled, style]}
      pressedStyle={styles.pillPressed}
      scale={false}
      haptic="light"
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? t("editor.exportLongImage")}
      accessibilityState={{ disabled }}
      onPress={() => {
        if (!disabled) onPress();
      }}
    >
      <Text style={styles.pillText}>{label ?? t("editor.export")}</Text>
    </PressableRow>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  pill: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.backgroundSecondary,
  },
  pillPressed: {
    backgroundColor: theme.colors.pressed,
  },
  pillDisabled: {
    opacity: 0.5,
  },
  pillText: {
    fontSize: 12,
    fontWeight: "500",
    letterSpacing: 0.2,
    color: theme.colors.textSecondary,
  },
});
