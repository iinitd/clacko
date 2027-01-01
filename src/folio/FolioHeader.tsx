import { StyleSheet, Text, View } from "react-native";
import { Icon, type IconName } from "../components/Icon";
import { PressableRow } from "../components/PressableRow";
import { useI18n } from "../i18n";
import { THEME } from "../styles/theme";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

// The shared header for every Folio surface (the Folios list, a data Folio,
// and a file viewer Folio). It matches the workspace file browser header:
// 52pt row, 17/500 centered title, 20pt icons centered 24pt from each edge.
export function FolioIconButton({
  icon,
  label,
  onPress,
  strokeWidth,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  strokeWidth?: number;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  return (
    <PressableRow
      style={styles.action}
      onPress={onPress}
      haptic="light"
      scale={false}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <View style={styles.actionInner}>
        <Icon name={icon} size={20} color={theme.colors.textSecondary} strokeWidth={strokeWidth} />
      </View>
    </PressableRow>
  );
}

// Full-mode Folio header: matches the file viewer's DocumentToc bar (48pt,
// left minimize button, centered 16/600 title).
export function FolioFullHeader({
  title,
  onMinimize,
  minimizeLabel,
}: {
  title: string;
  onMinimize: () => void;
  minimizeLabel: string;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  return (
    <View style={styles.fullWrap}>
      <View style={styles.fullTitleBar}>
        <PressableRow
          style={styles.fullMinButton}
          onPress={onMinimize}
          haptic="light"
          scale={false}
          accessibilityRole="button"
          accessibilityLabel={minimizeLabel}
        >
          <Icon name="minimize" size={18} strokeWidth={1.5} color={theme.colors.textSubtle} />
        </PressableRow>
        <Text style={styles.fullTitle} numberOfLines={1}>
          {title}
        </Text>
      </View>
    </View>
  );
}

export function FolioHeader({
  title,
  onBack,
  backLabel,
  rightAction,
  onOpenFolios,
}: {
  title: string;
  onBack?: () => void;
  backLabel?: string;
  rightAction?: { icon: IconName; label: string; onPress: () => void };
  /** Unified button in every Folio: jump straight back to the Folios list. */
  onOpenFolios?: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const { t } = useI18n();
  const action = rightAction ?? (onOpenFolios
    ? { icon: "rows" as const, label: t("folio.listTitle"), onPress: onOpenFolios }
    : undefined);
  return (
    <View style={styles.bar}>
      {onBack ? (
        <FolioIconButton
          icon="chevron-left"
          label={backLabel ?? "Back"}
          onPress={onBack}
          strokeWidth={2}
        />
      ) : (
        <View style={styles.slot} />
      )}
      <Text style={styles.title} numberOfLines={1}>
        {title}
      </Text>
      {action ? (
        <FolioIconButton icon={action.icon} label={action.label} onPress={action.onPress} />
      ) : (
        <View style={styles.slot} />
      )}
    </View>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  bar: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.borderSoft,
    backgroundColor: theme.colors.background,
  },
  action: {
    width: 40,
    height: 40,
    marginHorizontal: THEME.spacing.xs,
    borderRadius: THEME.radii.md,
    overflow: "hidden",
  },
  actionInner: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  slot: { width: 48, height: 48 },
  fullWrap: {
    position: "relative",
    zIndex: 20,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.borderSoft,
    backgroundColor: theme.colors.background,
  },
  fullTitleBar: {
    position: "relative",
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 48,
  },
  fullMinButton: {
    position: "absolute",
    left: THEME.spacing.xs,
    top: 0,
    bottom: 0,
    width: 40,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 2,
  },
  fullTitle: {
    flexShrink: 1,
    textAlign: "center",
    fontSize: 16,
    fontWeight: "600",
    letterSpacing: -0.01,
    color: theme.colors.text,
  },
  title: {
    flex: 1,
    maxWidth: "100%",
    paddingHorizontal: THEME.spacing.sm,
    textAlign: "center",
    fontSize: 17,
    fontWeight: "500",
    letterSpacing: 0.2,
    color: theme.colors.text,
  },
});
