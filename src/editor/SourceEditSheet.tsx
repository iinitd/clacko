import { useEffect, useRef, useState } from "react";
import {
  Alert,
  Animated,
  Easing,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from "react-native";
import { useConnectionStore } from "../stores/connection-store";
import { useEditorStore } from "../stores/editor-store";
import { readWorkspaceTextFile, useFilesStore } from "../stores/files-store";
import { Icon } from "../components/Icon";
import { hapticTap } from "../components/PressableRow";
import { showToast } from "../components/Toast";
import { useKeyboardInset } from "../hooks/use-keyboard-inset";
import { THEME } from "../styles/theme";
import { useI18n, type MessageKey } from "../i18n";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

type Translator = (key: MessageKey, params?: Record<string, string | number>) => string;

function confirmDialog(t: Translator, kind: "discard" | "overwrite"): Promise<boolean> {
  const title = kind === "discard" ? t("editor.discardTitle") : t("editor.conflictTitle");
  const body = kind === "discard" ? t("editor.discardBody") : t("editor.conflictBody");
  const confirm = kind === "discard" ? t("editor.discard") : t("editor.overwrite");
  if (Platform.OS === "web" && typeof window !== "undefined") {
    return Promise.resolve(window.confirm(body));
  }
  return new Promise((resolve) => {
    Alert.alert(
      title,
      body,
      [
        { text: t("common.cancel"), style: "cancel", onPress: () => resolve(false) },
        { text: confirm, style: "destructive", onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}

/**
 * Full editor for the open document's source. It is a deliberate place: no
 * backdrop tap and no drag-to-dismiss, and the close button asks before
 * throwing away edits. Saving writes the buffer back to the file.
 */
export function SourceEditSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  const path = useEditorStore((state) => state.documentPath);
  const sourceText = useEditorStore((state) => state.sourceText);
  const draft = useEditorStore((state) => state.sourceDraft);
  const setSourceDraft = useEditorStore((state) => state.setSourceDraft);
  const setSourceText = useEditorStore((state) => state.setSourceText);
  const cwd = useFilesStore((state) => state.cwd);
  const keyboardInset = useKeyboardInset();
  const { height } = useWindowDimensions();
  // The panel rises on its own animation and the dim layer fades separately.
  // Modal's own "slide" drags the dim layer up with the panel, which reads as a
  // dark sheet climbing the screen behind the editor.
  const [mounted, setMounted] = useState(visible);
  const progress = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!visible) return;
    setMounted(true);
    Animated.timing(progress, {
      toValue: 1,
      duration: 260,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, [visible, progress]);

  useEffect(() => {
    if (visible || !mounted) return;
    Animated.timing(progress, {
      toValue: 0,
      duration: 200,
      easing: Easing.in(Easing.cubic),
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished) setMounted(false);
    });
  }, [visible, mounted, progress]);
  const [focused, setFocused] = useState(false);
  const [saving, setSaving] = useState(false);
  // A multiline input can settle at the end of a long value, leaving the top
  // of the file out of view. Re-anchor at the first line each time the sheet
  // opens; the controlled selection is released on the first interaction.
  const [anchor, setAnchor] = useState<{ start: number; end: number } | null>(null);

  useEffect(() => {
    if (visible) setAnchor({ start: 0, end: 0 });
  }, [visible]);

  const value = draft ?? sourceText ?? "";
  const dirty = draft !== null && draft !== sourceText;
  const name = path ? path.split("/").pop() || path : "";
  const fontFamily = Platform.select({
    ios: "Menlo",
    android: "monospace",
    default: "ui-monospace, SFMono-Regular, Menlo, monospace",
  });

  async function requestClose() {
    if (saving) return;
    if (!dirty) {
      onClose();
      return;
    }
    const discard = await confirmDialog(t, "discard");
    if (!discard) return;
    setSourceDraft(null);
    onClose();
  }

  async function save() {
    const activeClient = useConnectionStore.getState().client;
    const workspace = useFilesStore.getState().cwd;
    const store = useEditorStore.getState();
    if (!activeClient?.writeTextFile || !workspace || !store.documentPath) return;
    if (store.sourceDraft === null) {
      onClose();
      return;
    }
    const targetPath = store.documentPath;
    const text = store.sourceDraft;
    setSaving(true);
    try {
      const onDisk = await readWorkspaceTextFile(workspace, targetPath).catch(() => null);
      if (onDisk !== null && onDisk !== store.sourceText) {
        const overwrite = await confirmDialog(t, "overwrite");
        if (!overwrite) return;
      }
      await activeClient.writeTextFile(workspace, targetPath, text);
      const latest = useEditorStore.getState();
      if (latest.documentPath === targetPath) {
        latest.setSourceText(text);
        latest.setSourceDraft(null);
      }
      hapticTap("selection");
      showToast(t("editor.savedToast"));
      onClose();
    } catch (error) {
      showToast(error instanceof Error ? error.message : t("editor.saveFailed"));
    } finally {
      setSaving(false);
    }
  }

  if (!mounted) return null;

  const translateY = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [Math.round(height * 0.9), 0],
  });

  return (
    <Modal
      visible
      animationType="none"
      transparent
      onRequestClose={() => {
        void requestClose();
      }}
    >
      {/* The dim layer takes no press handler: tapping it does nothing, and
          there is no drag gesture, so the only ways out are × and ✓. */}
      <View style={styles.backdrop}>
      <Animated.View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, styles.scrim, { opacity: progress }]}
      />
      <Animated.View
        style={[
          styles.container,
          {
            paddingBottom: focused ? keyboardInset : 0,
            transform: [{ translateY }],
          },
        ]}
      >
        <View style={styles.header}>
          <Pressable
            onPress={() => {
              hapticTap("light");
              void requestClose();
            }}
            hitSlop={10}
            style={({ pressed }) => [styles.headerAction, pressed && styles.headerActionPressed]}
            accessibilityRole="button"
            accessibilityLabel={t("common.close")}
          >
            <Icon name="close" size={20} color={theme.colors.textSecondary} />
          </Pressable>
          <View style={styles.headerCenter}>
            <Text style={styles.title} numberOfLines={1}>
              {name}
            </Text>
            <Text style={styles.subtitle}>
              {saving
                ? t("editor.saving")
                : dirty
                  ? t("editor.unsaved")
                  : t("editor.saved")}
            </Text>
          </View>
          <Pressable
            onPress={() => {
              if (saving) return;
              hapticTap("selection");
              void save();
            }}
            disabled={saving}
            hitSlop={10}
            style={({ pressed }) => [styles.headerAction, pressed && styles.headerActionPressed]}
            accessibilityRole="button"
            accessibilityLabel={t("editor.save")}
            accessibilityState={{ disabled: saving }}
          >
            <Icon
              name="check"
              size={21}
              color={saving ? theme.colors.textMuted : theme.colors.text}
            />
          </Pressable>
        </View>
        <TextInput
          key={path}
          style={[styles.input, { fontFamily }]}
          value={value}
          selection={anchor ?? undefined}
          onSelectionChange={() => {
            if (anchor) setAnchor(null);
          }}
          onChangeText={(text) => setSourceDraft(text)}
          multiline
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          textAlignVertical="top"
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          accessibilityLabel={t("editor.editSource")}
          scrollEnabled
        />
      </Animated.View>
      </View>
    </Modal>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: "flex-end",
  },
  scrim: {
    backgroundColor: theme.colors.overlay,
  },
  container: {
    height: "90%",
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    overflow: "hidden",
    backgroundColor: theme.colors.background,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 56,
    paddingHorizontal: THEME.spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.borderSoft,
  },
  headerAction: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 22,
  },
  headerActionPressed: { opacity: 0.5 },
  headerCenter: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    minWidth: 0,
  },
  title: {
    fontSize: 15,
    fontWeight: "600",
    color: theme.colors.text,
    maxWidth: "100%",
  },
  subtitle: {
    marginTop: 1,
    fontSize: 11,
    color: theme.colors.textMuted,
  },
  input: {
    flex: 1,
    minHeight: 0,
    paddingHorizontal: THEME.spacing.md,
    paddingTop: THEME.spacing.sm,
    paddingBottom: THEME.spacing.lg,
    fontSize: 13,
    lineHeight: 19,
    color: theme.colors.text,
    backgroundColor: theme.colors.backgroundSecondary,
  },
});
