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

/** Describe a Folio and send it to the current agent to create. */
export function AddFolioDialog({
  visible,
  onCancel,
  onSubmit,
}: {
  visible: boolean;
  onCancel: () => void;
  onSubmit: (description: string) => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  const [description, setDescription] = useState("");

  useEffect(() => {
    if (visible) setDescription("");
  }, [visible]);

  const trimmed = description.trim();

  function submit() {
    if (!trimmed) return;
    Keyboard.dismiss();
    onSubmit(trimmed);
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
          <Text style={styles.title}>{t("folio.addTitle")}</Text>
          <Text style={styles.hint}>{t("folio.addHint")}</Text>
          <TextInput
            style={styles.input}
            value={description}
            onChangeText={setDescription}
            placeholder={t("folio.addPlaceholder")}
            placeholderTextColor={theme.colors.textMuted}
            multiline
            autoFocus
            textAlignVertical="top"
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
              <Text style={styles.confirmText}>{t("folio.addSend")}</Text>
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
  title: {
    fontSize: 17,
    fontWeight: "600",
    color: theme.colors.text,
  },
  hint: {
    fontSize: 12.5,
    lineHeight: 18,
    color: theme.colors.textSecondary,
    marginTop: -6,
  },
  input: {
    minHeight: 110,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: THEME.radii.lg,
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: 11,
    fontSize: 15,
    lineHeight: 21,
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
  pressed: { opacity: 0.6 },
  confirm: { backgroundColor: theme.colors.primary },
  confirmDisabled: { opacity: 0.4 },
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
