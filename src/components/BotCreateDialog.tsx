import { useEffect, useState } from "react";
import {
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { THEME } from "../styles/theme";
import { useI18n } from "../i18n";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";
import {
  BOT_AVATAR_IDS,
  BotAvatar,
  DEFAULT_BOT_AVATAR,
  type BotAvatarId,
} from "./BotAvatar";
/** Dialog for creating a bot: pick its avatar and type its name. */
export function BotCreateDialog({
  visible,
  onCancel,
  onSubmit,
}: {
  visible: boolean;
  onCancel: () => void;
  onSubmit: (name: string, avatar: BotAvatarId) => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  const [name, setName] = useState("");
  const [avatar, setAvatar] = useState<BotAvatarId>(DEFAULT_BOT_AVATAR);

  useEffect(() => {
    if (!visible) return;
    setName("");
    setAvatar(DEFAULT_BOT_AVATAR);
  }, [visible]);

  const trimmed = name.trim();

  function submit() {
    if (!trimmed) return;
    Keyboard.dismiss();
    onSubmit(trimmed, avatar);
  }

  function cancel() {
    Keyboard.dismiss();
    onCancel();
  }

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={cancel}>
      <KeyboardAvoidingView
        style={styles.overlay}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <Pressable style={StyleSheet.absoluteFill} onPress={cancel} />
        <View style={styles.card}>
          <View style={styles.header}>
            <Text style={styles.title}>{t("bot.create")}</Text>
            <View style={styles.preview}>
              <BotAvatar avatar={avatar} size={24} color={theme.colors.textSecondary} animated />
            </View>
          </View>
          <Text style={styles.sectionLabel}>{t("bot.avatar")}</Text>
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
                  onPress={() => setAvatar(id)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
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
          <TextInput
            style={styles.input}
            value={name}
            onChangeText={setName}
            placeholder={t("bot.newPlaceholder")}
            autoFocus
            autoCapitalize="words"
            autoCorrect={false}
            returnKeyType="done"
            onSubmitEditing={submit}
          />
          <View style={styles.actions}>
            <Pressable
              style={({ pressed }) => [styles.action, pressed && styles.pressed]}
              onPress={cancel}
              accessibilityRole="button"
            >
              <Text style={styles.cancelText}>{t("common.cancel")}</Text>
            </Pressable>
            <Pressable
              style={({ pressed }) => [
                styles.action,
                styles.confirm,
                !trimmed && styles.confirmDisabled,
                pressed && styles.pressed,
              ]}
              onPress={submit}
              disabled={!trimmed}
              accessibilityRole="button"
              accessibilityState={{ disabled: !trimmed }}
            >
              <Text style={styles.confirmText}>{t("bot.create")}</Text>
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  overlay: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: THEME.spacing.xl,
    backgroundColor: theme.colors.overlay,
  },
  card: {
    width: "100%",
    maxWidth: 360,
    gap: THEME.spacing.md,
    padding: THEME.spacing.lg,
    borderRadius: THEME.radii.xl,
    backgroundColor: theme.colors.background,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  title: {
    fontSize: 17,
    fontWeight: "600",
    color: theme.colors.text,
  },
  preview: {
    width: 36,
    height: 36,
    borderRadius: 18,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.canvas,
    borderWidth: 1,
    borderColor: theme.mode === "dark" ? "rgba(255,255,255,0.22)" : "rgba(24,24,27,0.10)",
  },
  sectionLabel: {
    fontSize: 12,
    fontWeight: "600",
    color: theme.colors.textSecondary,
    marginBottom: -THEME.spacing.xs,
  },
  avatarGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  avatarOption: {
    width: 48,
    height: 48,
    borderRadius: 24,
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
  input: {
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: THEME.radii.lg,
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: 11,
    fontSize: 15,
    color: theme.colors.text,
    backgroundColor: theme.colors.background,
  },
  actions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: THEME.spacing.sm,
    marginTop: THEME.spacing.xs,
  },
  action: {
    paddingHorizontal: THEME.spacing.lg,
    paddingVertical: 9,
    borderRadius: THEME.radii.lg,
  },
  pressed: {
    opacity: 0.6,
  },
  confirm: {
    backgroundColor: theme.colors.primary,
  },
  confirmDisabled: {
    opacity: 0.4,
  },
  cancelText: {
    fontSize: 15,
    color: theme.colors.textSecondary,
  },
  confirmText: {
    fontSize: 15,
    fontWeight: "600",
    color: theme.colors.onPrimary,
  },
});
