import { useEffect, useState } from "react";
import { Keyboard, Modal, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { Icon } from "./Icon";
import {
  WORKSPACE_DOODLE_IDS,
  WorkspaceDoodle,
  encodeWorkspaceDoodle,
  normalizeWorkspaceEmoji,
  parseWorkspaceDoodle,
  type WorkspaceDoodleId,
} from "./WorkspaceDoodle";
import { THEME } from "../styles/theme";
import { useI18n } from "../i18n";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

const QUICK_EMOJIS = ["😀", "😎", "🥳", "🐱", "🐶", "🐻", "🐰", "🦊", "🐼", "🌱", "🌸", "⭐"];

/**
 * Workspace icon picker: pick one of the built-in doodles, tap a quick emoji,
 * type a custom emoji, or choose the default grid glyph.
 */
export function WorkspaceIconDialog({
  visible,
  title,
  message,
  initialValue,
  onCancel,
  onSubmit,
}: {
  visible: boolean;
  title: string;
  message?: string;
  initialValue: string;
  onCancel: () => void;
  onSubmit: (value: string | null) => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  const [emojiText, setEmojiText] = useState("");
  const [doodle, setDoodle] = useState<WorkspaceDoodleId | null>(null);
  const [useDefault, setUseDefault] = useState(false);
  const [keyboardVisible, setKeyboardVisible] = useState(false);

  useEffect(() => {
    if (!visible) {
      setKeyboardVisible(false);
      return;
    }
    const shown = Keyboard.addListener("keyboardDidShow", () => setKeyboardVisible(true));
    const hidden = Keyboard.addListener("keyboardDidHide", () => setKeyboardVisible(false));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    const parsed = parseWorkspaceDoodle(initialValue);
    if (parsed) {
      setDoodle(parsed);
      setEmojiText("");
      setUseDefault(false);
    } else if (initialValue.trim()) {
      setDoodle(null);
      setEmojiText(initialValue);
      setUseDefault(false);
    } else {
      setDoodle(null);
      setEmojiText("");
      setUseDefault(true);
    }
  }, [visible, initialValue]);

  function submit() {
    Keyboard.dismiss();
    if (useDefault || (!doodle && !emojiText.trim())) {
      onSubmit(null);
      return;
    }
    if (doodle) {
      onSubmit(encodeWorkspaceDoodle(doodle));
      return;
    }
    onSubmit(normalizeWorkspaceEmoji(emojiText));
  }

  function cancel() {
    Keyboard.dismiss();
    onCancel();
  }

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={cancel}>
      <View style={styles.overlay}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={() => {
            if (keyboardVisible) {
              Keyboard.dismiss();
              return;
            }
            cancel();
          }}
        />
        <View style={styles.card}>
          <Pressable style={styles.topRegion} onPress={() => Keyboard.dismiss()}>
            <Text style={styles.title}>{title}</Text>
            {message ? <Text style={styles.message}>{message}</Text> : null}
            <View style={styles.grid}>
              <Pressable
                style={({ pressed }) => [
                  styles.tile,
                  useDefault && styles.tileActive,
                  pressed && styles.pressed,
                ]}
                onPress={() => {
                  Keyboard.dismiss();
                  setUseDefault(true);
                  setDoodle(null);
                  setEmojiText("");
                }}
                accessibilityRole="button"
                accessibilityState={{ selected: useDefault }}
                accessibilityLabel={t("workspace.defaultIcon")}
              >
                <Icon name="grid" size={19} color={theme.colors.textSecondary} />
              </Pressable>
              {WORKSPACE_DOODLE_IDS.map((id) => {
                const active = !useDefault && doodle === id;
                return (
                  <Pressable
                    key={id}
                    style={({ pressed }) => [
                      styles.tile,
                      active && styles.tileActive,
                      pressed && styles.pressed,
                    ]}
                    onPress={() => {
                      Keyboard.dismiss();
                      setDoodle(id);
                      setEmojiText("");
                      setUseDefault(false);
                    }}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    accessibilityLabel={id}
                  >
                    <WorkspaceDoodle
                      name={id}
                      size={21}
                      color={active ? theme.colors.primary : theme.colors.textSecondary}
                    />
                  </Pressable>
                );
              })}
            </View>
            <Text style={styles.sectionLabel}>{t("workspace.quickEmojis")}</Text>
            <View style={styles.grid}>
              {QUICK_EMOJIS.map((emoji) => {
                const active = !useDefault && !doodle && emojiText === emoji;
                return (
                  <Pressable
                    key={emoji}
                    style={({ pressed }) => [
                      styles.tile,
                      active && styles.tileActive,
                      pressed && styles.pressed,
                    ]}
                    onPress={() => {
                      Keyboard.dismiss();
                      setEmojiText(emoji);
                      setDoodle(null);
                      setUseDefault(false);
                    }}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    accessibilityLabel={emoji}
                  >
                    <Text style={styles.emojiTile}>{emoji}</Text>
                  </Pressable>
                );
              })}
            </View>
          </Pressable>
          <View style={styles.inputRow}>
            <TextInput
              style={styles.input}
              value={emojiText}
              onChangeText={(text) => {
                setEmojiText(text);
                if (text.trim()) {
                  setDoodle(null);
                  setUseDefault(false);
                }
              }}
              placeholder={t("workspace.customEmojiPlaceholder")}
              placeholderTextColor={theme.colors.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="done"
              onSubmitEditing={submit}
            />
          </View>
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
                pressed && styles.pressed,
              ]}
              onPress={submit}
              accessibilityRole="button"
            >
              <Text style={styles.confirmText}>{t("common.save")}</Text>
            </Pressable>
          </View>
        </View>
      </View>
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
  title: {
    fontSize: 17,
    fontWeight: "600",
    color: theme.colors.text,
  },
  message: {
    fontSize: 13,
    lineHeight: 18,
    color: theme.colors.textSecondary,
    marginTop: -THEME.spacing.sm,
  },
  sectionLabel: {
    fontSize: 12,
    fontWeight: "500",
    color: theme.colors.textSecondary,
  },
  emojiTile: {
    fontSize: 22,
    lineHeight: 26,
    textAlign: "center",
  },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  tile: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.backgroundSecondary,
  },
  tileActive: {
    borderColor: theme.colors.primary,
    backgroundColor: theme.colors.background,
  },
  inputRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  input: {
    flex: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: THEME.radii.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
    fontSize: 15,
    color: theme.colors.text,
  },
  topRegion: {
    gap: THEME.spacing.md,
  },
  actions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: THEME.spacing.sm,
  },
  action: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: THEME.radii.md,
  },
  confirm: {
    backgroundColor: theme.colors.primary,
  },
  cancelText: {
    fontSize: 14,
    color: theme.colors.textSecondary,
  },
  confirmText: {
    fontSize: 14,
    fontWeight: "600",
    color: theme.colors.onPrimary,
  },
  pressed: {
    opacity: 0.6,
  },
});
