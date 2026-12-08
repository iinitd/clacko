import {
  View,
  Text,
  StyleSheet,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { PressableRow } from "./PressableRow";
import { useI18n } from "../i18n";
import { THEME } from "../styles/theme";
import { useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

export type LongImageBusy = "save" | "export" | null;

/**
 * The Save / Export pair shared by the document panel and the web-preview
 * header. Save writes straight to Photos; Export opens the system share sheet.
 * Both render through the same native image pass, so the caller only owns which
 * one is busy.
 */
export function LongImageActions({
  onSave,
  onExport,
  busy = null,
  style,
}: {
  onSave?: () => void;
  onExport?: () => void;
  busy?: LongImageBusy;
  style?: StyleProp<ViewStyle>;
}) {
  const styles = useThemedStyles(makeStyles);
  const { t } = useI18n();

  return (
    <View style={[styles.row, style]}>
      {onSave ? (
        <PressableRow
          style={[styles.pill, busy === "save" && styles.pillBusy]}
          pressedStyle={styles.pillPressed}
          scale={false}
          haptic="light"
          disabled={busy !== null}
          accessibilityRole="button"
          accessibilityLabel={t("editor.saveLongImageToPhotos")}
          accessibilityState={{ disabled: busy !== null, busy: busy === "save" }}
          onPress={() => {
            if (busy) return;
            onSave();
          }}
        >
          <Text style={styles.pillText}>Save</Text>
        </PressableRow>
      ) : null}
      {onExport ? (
        <PressableRow
          style={[styles.pill, busy === "export" && styles.pillBusy]}
          pressedStyle={styles.pillPressed}
          scale={false}
          haptic="light"
          disabled={busy !== null}
          accessibilityRole="button"
          accessibilityLabel={t("editor.exportLongImage")}
          accessibilityState={{ disabled: busy !== null, busy: busy === "export" }}
          onPress={() => {
            if (busy) return;
            onExport();
          }}
        >
          <Text style={styles.pillText}>Export</Text>
        </PressableRow>
      ) : null}
    </View>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: THEME.spacing.sm,
  },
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
  pillBusy: {
    opacity: 0.5,
  },
  pillText: {
    fontSize: 12,
    fontWeight: "500",
    letterSpacing: 0.2,
    color: theme.colors.textSecondary,
  },
});
