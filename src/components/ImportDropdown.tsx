import { useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Icon, type IconName } from "./Icon";
import { PressableRow } from "./PressableRow";
import { RingSpinner } from "./RingSpinner";
import { THEME } from "../styles/theme";
import { useI18n } from "../i18n";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

/**
 * The workspace import action: one button that opens a small dropdown to
 * choose between the system file picker and the photo library.
 */
export function ImportDropdown({
  onFiles,
  onPhotos,
}: {
  onFiles: () => Promise<void> | void;
  onPhotos: () => Promise<void> | void;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  async function choose(action: () => Promise<void> | void) {
    if (busyRef.current) return;
    setOpen(false);
    busyRef.current = true;
    setBusy(true);
    try {
      await action();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <View style={styles.wrap}>
      <PressableRow
        style={[styles.pill, busy && styles.pillBusy]}
        haptic="light"
        scale={false}
        disabled={busy}
        onPress={() => setOpen((value) => !value)}
        accessibilityRole="button"
        accessibilityLabel={busy ? t("files.importing") : t("files.importButton")}
        accessibilityState={{ expanded: open, busy }}
      >
        {busy ? (
          <RingSpinner size={12} tone="muted" />
        ) : (
          <Icon name="plus" size={13} color={theme.colors.textSecondary} />
        )}
        <Text style={styles.pillText}>
          {busy ? t("files.importing") : t("files.importButton")}
        </Text>
        {busy ? null : (
          <Icon
            name={open ? "chevron-up" : "chevron-down"}
            size={12}
            color={theme.colors.textSecondary}
          />
        )}
      </PressableRow>
      {open && !busy ? (
        <View style={styles.menu}>
          <ImportOption
            icon="file"
            label={t("files.importFromFiles")}
            onPress={() => void choose(onFiles)}
          />
          <ImportOption
            icon="image"
            label={t("files.importPhotos")}
            onPress={() => void choose(onPhotos)}
          />
        </View>
      ) : null}
    </View>
  );
}

function ImportOption({
  icon,
  label,
  onPress,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  return (
    <PressableRow
      style={styles.option}
      haptic="light"
      scale={false}
      pressTint={false}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Icon name={icon} size={14} color={theme.colors.textSecondary} />
      <Text style={styles.optionText}>{label}</Text>
    </PressableRow>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  wrap: {
    position: "relative",
    zIndex: 30,
    elevation: 30,
  },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.background,
  },
  pillBusy: {
    opacity: 0.7,
  },
  pillText: {
    fontSize: 12,
    fontWeight: "500",
    color: theme.colors.textSecondary,
  },
  menu: {
    position: "absolute",
    top: "100%",
    right: 0,
    marginTop: 6,
    minWidth: 156,
    paddingVertical: 4,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.background,
    shadowColor: theme.colors.shadow,
    shadowOpacity: 0.12,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 12,
    zIndex: 40,
  },
  option: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  optionText: {
    fontSize: 13,
    color: theme.colors.text,
  },
});
