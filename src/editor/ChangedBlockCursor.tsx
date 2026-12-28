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
    top: 10,
    left: 10,
    right: 10,
    zIndex: 20,
  },
  // Mirrors the floating ActivityStrip at the bottom of the card: full-width
  // strip, translucent surface, hairline border and a soft floating shadow.
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 32,
    paddingLeft: THEME.spacing.md,
    paddingRight: 4,
    paddingVertical: 4,
    borderRadius: 14,
    backgroundColor: theme.colors.successSoftTranslucent,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.successBorder,
    shadowColor: theme.colors.shadow,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.08,
    shadowRadius: 10,
    elevation: 4,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 999,
    backgroundColor: theme.colors.success,
  },
  label: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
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
