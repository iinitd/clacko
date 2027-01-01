import { Pressable, StyleSheet, Text } from "react-native";
import { Icon } from "../components/Icon";
import { THEME } from "../styles/theme";
import { useI18n } from "../i18n";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

// Matches ActivityStrip: the minimized file restore pill sits in the same
// bottom slot inside the File Explorer card.
export function RestoreFileStrip({
  title,
  onPress,
}: {
  title: string;
  onPress: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  return (
    <Pressable
      style={({ pressed }) => [styles.strip, pressed ? styles.pressed : null]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={t("editor.restoreDocument")}
    >
      <Icon name="file" size={14} color={theme.colors.textSecondary} />
      <Text style={styles.label} numberOfLines={1}>
        {t("editor.restoreDocument")}
      </Text>
      <Text style={styles.preview} numberOfLines={1} ellipsizeMode="tail">
        {title}
      </Text>
      <Icon name="chevron-right" size={14} color={theme.colors.textSubtle} />
    </Pressable>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  strip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 32,
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: 5,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.borderSoft,
    backgroundColor: theme.colors.surfaceTranslucent,
    shadowColor: theme.colors.shadow,
    shadowOpacity: 0.08,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  pressed: { opacity: 0.68 },
  label: {
    fontSize: 12,
    fontWeight: "600",
    color: theme.colors.textSecondary,
  },
  preview: {
    flex: 1,
    fontSize: 12,
    color: theme.colors.textMuted,
  },
});
