import { useEffect, useState } from "react";
import {
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Icon } from "./Icon";
import { THEME } from "../styles/theme";
import { useI18n } from "../i18n";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

/**
 * A small text prompt. React Native's Alert.prompt is iOS-only, and the action
 * has to exist on every platform the app runs on.
 */
export function PromptDialog({
  visible,
  title,
  message,
  placeholder,
  initialValue = "",
  confirmLabel,
  randomize,
  onCancel,
  onSubmit,
}: {
  visible: boolean;
  title: string;
  message?: string;
  placeholder?: string;
  initialValue?: string;
  confirmLabel?: string;
  /** When present, a dice button offers a generated value. */
  randomize?: () => string;
  onCancel: () => void;
  onSubmit: (value: string) => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  const resolvedConfirmLabel = confirmLabel ?? t("common.save");
  const [value, setValue] = useState(initialValue);

  useEffect(() => {
    if (visible) setValue(initialValue);
  }, [visible, initialValue]);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <View style={styles.overlay}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onCancel} />
        <View style={styles.card}>
          <Text style={styles.title}>{title}</Text>
          {message ? <Text style={styles.message}>{message}</Text> : null}
          <View style={styles.inputRow}>
            <TextInput
              style={[styles.input, styles.inputField]}
              value={value}
              onChangeText={setValue}
              placeholder={placeholder}
              autoFocus
              autoCapitalize="words"
              autoCorrect={false}
              returnKeyType="done"
              onSubmitEditing={() => onSubmit(value)}
            />
            {randomize ? (
              <Pressable
                style={({ pressed }) => [styles.dice, pressed && styles.actionPressed]}
                onPress={() => setValue(randomize())}
                accessibilityRole="button"
                accessibilityLabel={t("connection.namePlaceholder")}
              >
                <Icon name="dice" size={18} color={theme.colors.textSecondary} />
              </Pressable>
            ) : null}
          </View>
          <View style={styles.actions}>
            <Pressable
              style={({ pressed }) => [styles.action, pressed && styles.actionPressed]}
              onPress={onCancel}
              accessibilityRole="button"
            >
              <Text style={styles.cancelText}>{t("common.cancel")}</Text>
            </Pressable>
            <Pressable
              style={({ pressed }) => [
                styles.action,
                styles.confirm,
                pressed && styles.actionPressed,
              ]}
              onPress={() => onSubmit(value)}
              accessibilityRole="button"
            >
              <Text style={styles.confirmText}>{resolvedConfirmLabel}</Text>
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
  inputRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: THEME.spacing.sm,
  },
  inputField: {
    flex: 1,
  },
  dice: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: THEME.radii.lg,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.background,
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
  actionPressed: {
    opacity: 0.6,
  },
  confirm: {
    backgroundColor: theme.colors.primary,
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
