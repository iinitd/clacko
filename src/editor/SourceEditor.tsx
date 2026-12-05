import { useEffect, useMemo, useState } from "react";
import {
  Alert,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useConnectionStore } from "../stores/connection-store";
import { useEditorStore } from "../stores/editor-store";
import { readWorkspaceTextFile, useFilesStore } from "../stores/files-store";
import { hapticTap } from "../components/PressableRow";
import { showToast } from "../components/Toast";
import { useKeyboardInset } from "../hooks/use-keyboard-inset";
import { THEME } from "../styles/theme";
import { useI18n, type MessageKey } from "../i18n";

type Translator = (key: MessageKey, params?: Record<string, string | number>) => string;

function confirmOverwrite(t: Translator): Promise<boolean> {
  if (Platform.OS === "web" && typeof window !== "undefined") {
    return Promise.resolve(window.confirm(t("editor.conflictBody")));
  }
  return new Promise((resolve) => {
    Alert.alert(
      t("editor.conflictTitle"),
      t("editor.conflictBody"),
      [
        { text: t("common.cancel"), style: "cancel", onPress: () => resolve(false) },
        { text: t("editor.overwrite"), style: "destructive", onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}

/**
 * The raw file, in place of the rendered page. Edits are held as a draft so a
 * save can compare against what was read: if the agent touched the file while
 * it was open, the reader is asked before their version replaces it.
 */
export function SourceEditor() {
  const { t } = useI18n();
  const path = useEditorStore((state) => state.documentPath);
  const sourceText = useEditorStore((state) => state.sourceText);
  const draft = useEditorStore((state) => state.sourceDraft);
  const setSourceDraft = useEditorStore((state) => state.setSourceDraft);
  const setSourceText = useEditorStore((state) => state.setSourceText);
  const client = useConnectionStore((state) => state.client);
  const cwd = useFilesStore((state) => state.cwd);
  const writable = typeof client?.writeTextFile === "function";
  const keyboardInset = useKeyboardInset();
  const [focused, setFocused] = useState(false);
  const [saving, setSaving] = useState(false);
  // A multiline input that mounts with a long value can put the caret at the
  // end, which leaves the view scrolled past the file: the last line sits at
  // the top and the rest is blank. Anchor each document at its first line; the
  // controlled selection is dropped on the first real interaction.
  const [anchor, setAnchor] = useState<{ start: number; end: number } | null>(null);

  useEffect(() => {
    setAnchor({ start: 0, end: 0 });
  }, [path]);

  const value = draft ?? sourceText ?? "";
  const dirty = draft !== null && draft !== sourceText;
  const fontFamily = useMemo(
    () =>
      Platform.select({
        ios: "Menlo",
        android: "monospace",
        default: "ui-monospace, SFMono-Regular, Menlo, monospace",
      }),
    [],
  );

  async function save() {
    const activeClient = useConnectionStore.getState().client;
    const workspace = useFilesStore.getState().cwd;
    const store = useEditorStore.getState();
    if (!activeClient?.writeTextFile || !workspace || !store.documentPath) return;
    if (store.sourceDraft === null) return;
    const targetPath = store.documentPath;
    const text = store.sourceDraft;
    setSaving(true);
    try {
      const onDisk = await readWorkspaceTextFile(workspace, targetPath).catch(() => null);
      if (onDisk !== null && onDisk !== store.sourceText) {
        const overwrite = await confirmOverwrite(t);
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
    } catch (error) {
      showToast(error instanceof Error ? error.message : t("editor.saveFailed"));
    } finally {
      setSaving(false);
    }
  }

  if (!path || sourceText === null) return null;

  return (
    <View
      style={[
        styles.container,
        { paddingBottom: focused ? keyboardInset : 0 },
      ]}
    >
      <View style={styles.toolbar}>
        <Text style={styles.status} numberOfLines={1}>
          {!writable
            ? t("editor.sourceReadOnly")
            : dirty
              ? t("editor.unsaved")
              : t("editor.saved")}
        </Text>
        {writable ? (
          <View style={styles.actions}>
            {dirty ? (
              <Pressable
                onPress={() => setSourceDraft(null)}
                disabled={saving}
                hitSlop={8}
                style={({ pressed }) => [styles.revertButton, pressed && styles.saveButtonPressed]}
                accessibilityRole="button"
                accessibilityLabel={t("editor.revert")}
              >
                <Text style={styles.revertText}>{t("editor.revert")}</Text>
              </Pressable>
            ) : null}
            <Pressable
              onPress={() => {
                if (!dirty || saving) return;
                void save();
              }}
              disabled={!dirty || saving}
              hitSlop={8}
              style={({ pressed }) => [
                styles.saveButton,
                dirty && styles.saveButtonActive,
                pressed && dirty && styles.saveButtonPressed,
              ]}
              accessibilityRole="button"
              accessibilityLabel={t("editor.save")}
              accessibilityState={{ disabled: !dirty || saving }}
            >
              <Text style={[styles.saveText, dirty && styles.saveTextActive]}>
                {saving ? t("editor.saving") : t("editor.save")}
              </Text>
            </Pressable>
          </View>
        ) : null}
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
        editable={writable}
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
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    minHeight: 0,
    backgroundColor: THEME.colors.backgroundSecondary,
  },
  toolbar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    minHeight: 40,
    paddingHorizontal: THEME.spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: THEME.colors.borderSoft,
    backgroundColor: THEME.colors.background,
  },
  status: {
    flex: 1,
    fontSize: 12,
    color: THEME.colors.textMuted,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  revertButton: {
    paddingVertical: 5,
  },
  revertText: {
    fontSize: 13,
    color: THEME.colors.textMuted,
  },
  saveButton: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: THEME.colors.border,
  },
  saveButtonActive: {
    backgroundColor: THEME.colors.surface,
    borderColor: THEME.colors.textMuted,
  },
  saveButtonPressed: { opacity: 0.6 },
  saveText: {
    fontSize: 13,
    color: THEME.colors.textMuted,
  },
  saveTextActive: {
    color: THEME.colors.text,
    fontWeight: "600",
  },
  input: {
    flex: 1,
    minHeight: 0,
    paddingHorizontal: THEME.spacing.md,
    paddingTop: THEME.spacing.sm,
    paddingBottom: THEME.spacing.lg,
    fontSize: 13,
    lineHeight: 19,
    color: THEME.colors.text,
    backgroundColor: THEME.colors.backgroundSecondary,
  },
});
