import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { THEME } from "../styles/theme";
import { useI18n } from "../i18n";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";
import {
  BOT_AVATAR_IDS,
  BotAvatar,
  resolveBotAvatar,
  type BotAvatarId,
} from "./BotAvatar";

/**
 * Inline bot editor for the bot info sheet: pick an avatar, change the name,
 * or archive the bot. Kept as fields rather than a modal so the sheet owns the
 * surface and dismissal.
 */
export function BotEditFields({
  initialName,
  initialAvatar,
  archiveDisabled = false,
  busy = false,
  onSave,
  onArchive,
}: {
  initialName: string;
  initialAvatar?: string | null;
  archiveDisabled?: boolean;
  busy?: boolean;
  onSave: (name: string, avatar: BotAvatarId) => void;
  onArchive: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  const [name, setName] = useState(initialName);
  const [avatar, setAvatar] = useState<BotAvatarId>(resolveBotAvatar(initialAvatar));

  useEffect(() => {
    setName(initialName);
    setAvatar(resolveBotAvatar(initialAvatar));
  }, [initialName, initialAvatar]);

  const trimmed = name.trim();
  const disabled = busy || !trimmed;

  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{t("bot.edit")}</Text>
      <View style={styles.nameRow}>
        <Text style={styles.rowLabel}>{t("bot.name")}</Text>
        <TextInput
          style={styles.input}
          value={name}
          onChangeText={setName}
          placeholder={t("bot.newPlaceholder")}
          placeholderTextColor={theme.colors.textMuted}
          autoCapitalize="words"
          autoCorrect={false}
          returnKeyType="done"
          editable={!busy}
          onSubmitEditing={() => {
            if (!disabled) onSave(trimmed, avatar);
          }}
        />
      </View>
      <View style={styles.avatarHeader}>
        <Text style={styles.rowLabel}>{t("bot.avatar")}</Text>
      </View>
      <View style={styles.avatarGrid}>
        {BOT_AVATAR_IDS.map((id) => {
          const active = avatar === id;
          return (
            <Pressable
              key={id}
              style={({ pressed }) => [
                styles.avatarOption,
                active && styles.avatarOptionActive,
                pressed && styles.pressed,
              ]}
              onPress={() => {
                if (!busy) setAvatar(id);
              }}
              disabled={busy}
              accessibilityRole="button"
              accessibilityState={{ selected: active, disabled: busy }}
              accessibilityLabel={id}
            >
              <BotAvatar
                avatar={id}
                size={22}
                color={active ? theme.colors.primary : theme.colors.textSecondary}
                animated={active}
              />
            </Pressable>
          );
        })}
      </View>
      <View style={styles.actions}>
        <Pressable
          style={({ pressed }) => [
            styles.archiveAction,
            (archiveDisabled || busy) && styles.disabled,
            pressed && styles.pressed,
          ]}
          onPress={onArchive}
          disabled={archiveDisabled || busy}
          accessibilityRole="button"
          accessibilityState={{ disabled: archiveDisabled || busy }}
        >
          <Text style={styles.archiveText}>{t("bot.archive")}</Text>
        </Pressable>
        <View style={styles.actionSpacer} />
        <Pressable
          style={({ pressed }) => [
            styles.saveAction,
            disabled && styles.disabled,
            pressed && styles.pressed,
          ]}
          onPress={() => {
            if (!disabled) onSave(trimmed, avatar);
          }}
          disabled={disabled}
          accessibilityRole="button"
          accessibilityState={{ disabled }}
        >
          <Text style={styles.saveText}>{t("common.save")}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  section: {
    gap: THEME.spacing.sm,
    paddingBottom: THEME.spacing.md,
    marginBottom: THEME.spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.borderSoft,
  },
  sectionTitle: {
    fontSize: 13,
    fontWeight: "600",
    color: theme.colors.textSecondary,
  },
  nameRow: {
    gap: 4,
  },
  avatarHeader: {
    marginTop: 2,
  },
  rowLabel: {
    fontSize: 13,
    color: theme.colors.textMuted,
  },
  input: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    borderRadius: THEME.radii.lg,
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: 10,
    fontSize: 15,
    color: theme.colors.text,
    backgroundColor: theme.colors.background,
  },
  avatarGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  avatarOption: {
    width: 44,
    height: 44,
    borderRadius: 22,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.background,
    borderWidth: 1,
    borderColor: theme.mode === "dark" ? "rgba(255,255,255,0.22)" : "rgba(24,24,27,0.10)",
  },
  avatarOptionActive: {
    borderWidth: 1.5,
    borderColor: theme.colors.primary,
    backgroundColor: theme.colors.canvas,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: THEME.spacing.sm,
    marginTop: 2,
  },
  actionSpacer: {
    flex: 1,
  },
  archiveAction: {
    paddingHorizontal: THEME.spacing.sm,
    paddingVertical: 8,
    borderRadius: THEME.radii.lg,
  },
  saveAction: {
    paddingHorizontal: THEME.spacing.lg,
    paddingVertical: 8,
    borderRadius: THEME.radii.lg,
    backgroundColor: theme.colors.primary,
  },
  pressed: {
    opacity: 0.6,
  },
  disabled: {
    opacity: 0.4,
  },
  archiveText: {
    fontSize: 15,
    color: theme.colors.errorText,
  },
  saveText: {
    fontSize: 15,
    fontWeight: "600",
    color: theme.colors.onPrimary,
  },
});
