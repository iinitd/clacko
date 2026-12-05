import { useCallback, useEffect, useState } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useConnectionStore } from "../stores/connection-store";
import { useEditorStore } from "../stores/editor-store";
import { useAnnotationStore } from "../stores/annotation-store";
import { Icon } from "../components/Icon";
import { SelectableText } from "../components/SelectableText";
import { hapticTap } from "../components/PressableRow";
import { THEME } from "../styles/theme";
import { useI18n } from "../i18n";
import { SourceEditSheet } from "./SourceEditSheet";
import type { BackendAttachment } from "../backend";

/**
 * The raw file, rendered read-only. Editing lives in a separate sheet so the
 * reading view never turns into a text field by accident: the reader opts in
 * with the Edit button, and leaving the sheet with unsaved changes asks first.
 */
export function SourceEditor() {
  const { t } = useI18n();
  const path = useEditorStore((state) => state.documentPath);
  const sourceText = useEditorStore((state) => state.sourceText);
  const client = useConnectionStore((state) => state.client);
  const writable = typeof client?.writeTextFile === "function";
  const [editing, setEditing] = useState(false);
  // Text selected in the source, bridged to the page's comment bar exactly as a
  // passage selected in the rendered document is.
  const [selection, setSelection] = useState<string | null>(null);
  const setCommentBridge = useEditorStore((state) => state.setCommentBridge);
  const polishAnnotation = useAnnotationStore((state) => state.polishAnnotation);
  const sendComment = useAnnotationStore((state) => state.sendComment);

  const send = useCallback(
    async (comment: string, attachments?: BackendAttachment[]) => {
      const selected = selection?.trim();
      if (selected) {
        setSelection(null);
        await polishAnnotation(
          {
            id: `ann-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            from: 0,
            to: 0,
            highlightedText: selection ?? selected,
            blockIds: [],
            comment: comment.trim(),
            status: "pending",
          },
          attachments,
        );
        return;
      }
      await sendComment(comment.trim(), null, attachments);
    },
    [polishAnnotation, selection, sendComment],
  );

  useEffect(() => {
    setCommentBridge({
      selectionText: selection,
      imageRef: null,
      onSend: send,
      onClearSelection: selection ? () => setSelection(null) : undefined,
    });
    return () => setCommentBridge(null);
  }, [selection, send, setCommentBridge]);

  if (!path || sourceText === null) return null;

  return (
    <View style={styles.container}>
      <View style={styles.toolbar}>
        <Text style={styles.status} numberOfLines={1}>
          {writable ? t("editor.sourceMode") : t("editor.sourceReadOnly")}
        </Text>
        {writable ? (
          <Pressable
            onPress={() => {
              hapticTap("light");
              setEditing(true);
            }}
            hitSlop={8}
            style={({ pressed }) => [styles.editButton, pressed && styles.editButtonPressed]}
            accessibilityRole="button"
            accessibilityLabel={t("editor.editSource")}
          >
            <Icon name="edit" size={14} color={THEME.colors.text} />
            <Text style={styles.editText}>{t("common.edit")}</Text>
          </Pressable>
        ) : null}
      </View>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
      >
        {/* A real text view, not <Text selectable>: on iOS the latter only
            offers a whole-block Copy, with no range selection or handles. */}
        <SelectableText
          text={sourceText}
          style={[styles.code, { fontFamily: MONO }]}
          onSelectionChange={({ start, end }) => {
            // A collapsed selection (a tap elsewhere) must not drop the quote:
            // the rendered document keeps the last passage until the comment
            // bar is cleared, and both views should behave the same way.
            if (end <= start) return;
            const selected = sourceText.slice(start, end);
            if (selected.trim()) setSelection(selected);
          }}
        />
      </ScrollView>
      <SourceEditSheet visible={editing} onClose={() => setEditing(false)} />
    </View>
  );
}

const MONO = Platform.select({
  ios: "Menlo",
  android: "monospace",
  default: "ui-monospace, SFMono-Regular, Menlo, monospace",
});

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
  editButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: THEME.colors.border,
  },
  editButtonPressed: { opacity: 0.6 },
  editText: {
    fontSize: 13,
    fontWeight: "600",
    color: THEME.colors.text,
  },
  scroll: { flex: 1, minHeight: 0 },
  scrollContent: {
    paddingHorizontal: THEME.spacing.md,
    paddingTop: THEME.spacing.sm,
    paddingBottom: THEME.spacing.xl,
  },
  code: {
    fontSize: 12,
    lineHeight: 18,
    color: THEME.colors.text,
  },
});
