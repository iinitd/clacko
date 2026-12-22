import { View, Text, StyleSheet } from "react-native";
import { PressableRow } from "../components/PressableRow";
import { Icon } from "../components/Icon";
import { THEME } from "../styles/theme";
import { t } from "../i18n";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

// A small floating control pinned to the top of the preview that jumps the
// scroll to the next (or previous) AI-changed block. Only visible when at
// least one block carries the `.clacko-changed` tint. The actual scroll + pulse
// happens inside the document shell (`jumpToChangedBlock`); this is just the
// trigger.
export function ChangedBlockCursor({
  count,
  onJumpNext,
  onJumpPrev,
}: {
  count: number;
  onJumpNext: () => void;
  onJumpPrev: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  if (count <= 0) return null;
  return (
    <View style={styles.wrap} pointerEvents="box-none">
      <View style={styles.pill}>
        <View style={styles.dot} />
        <Text style={styles.label} numberOfLines={1}>
          {count} AI edit{count === 1 ? "" : "s"}
        </Text>
        <PressableRow
          style={styles.btn}
          onPress={onJumpPrev}
          haptic="light"
          accessibilityLabel={t("editor.previousEdit")}
        >
          <View style={styles.btnInner}>
            <Icon name="chevron-up" size={16} color={theme.colors.successText} />
          </View>
        </PressableRow>
        <PressableRow
          style={styles.btn}
          onPress={onJumpNext}
          haptic="light"
          accessibilityLabel={t("editor.nextEdit")}
        >
          <View style={styles.btnInner}>
            <Icon name="chevron-down" size={16} color={theme.colors.successText} />
          </View>
        </PressableRow>
      </View>
    </View>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  wrap: {
    position: "absolute",
    top: THEME.spacing.sm,
    right: THEME.spacing.md,
    zIndex: 20,
  },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingLeft: 10,
    paddingRight: 4,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: theme.colors.successSoft,
    borderWidth: 1,
    borderColor: theme.colors.successBorder,
    shadowColor: theme.colors.shadow,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.08,
    shadowRadius: 4,
    elevation: 2,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 999,
    backgroundColor: theme.colors.success,
  },
  label: {
    fontSize: 14,
    fontWeight: "600",
    color: theme.colors.successText,
  },
  btn: {
    width: 26,
    height: 26,
    borderRadius: 999,
    overflow: "hidden",
    backgroundColor: theme.colors.successControl,
  },
  btnInner: {
    width: 26,
    height: 26,
    alignItems: "center",
    justifyContent: "center",
  },
});
