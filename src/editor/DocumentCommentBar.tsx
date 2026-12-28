import { memo } from "react";
import { View, Text, StyleSheet } from "react-native";
import { PressableRow } from "../components/PressableRow";
import {
  ComposerField,
  toBackendAttachments,
  useComposerName,
  useComposerPlaceholder,
  usePendingImages,
} from "../components/ComposerField";
import { useEditorStore } from "../stores/editor-store";
import { useActiveConnectionStatus, useConnectionStore, useLocalApiReady } from "../stores/connection-store";
import type { BackendAttachment } from "../backend";
import { THEME } from "../styles/theme";
import { useI18n } from "../i18n";
import { isWeb } from "../constants/platform";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

interface DocumentCommentBarProps {
  // The currently-highlighted passage, if any. When present it's shown as a
  // context chip and passed to the agent along with the comment; when null the
  // comment applies to the whole document.
  selectionText: string | null;
  // A tapped image / whiteboard reference, if any. Mutually exclusive with a
  // text selection: it's shown as a distinct chip and routed to the agent as an
  // asset reference by the caller.
  imageRef?: { label: string; kind: "image" | "whiteboard" } | null;
  // Send the comment to the agent. `selectionText` (or null) is attached by the
  // caller, together with any images picked in the bar.
  onSend: (comment: string, attachments?: BackendAttachment[]) => void | Promise<void>;
  secondaryAction?: {
    label: string;
    onSend: (comment: string, attachments?: BackendAttachment[]) => void | Promise<void>;
  };
  // Clear the active selection (dismiss the context chip without sending).
  onClearSelection?: () => void;
  // "standalone" (default) draws its own padded footer for the desktop editor.
  // "embedded" drops the outer chrome so it can be stacked inside the mobile
  // floating dock directly above the tab bar.
  variant?: "standalone" | "embedded";
  // Horizontal room the host already leaves beside the bar. The floating chip
  // bleeds by this much so it joins the host's surface instead of hovering over
  // the content above it as a loose translucent pill.
  insetX?: number;
}

// A persistent bar for commenting on the document. It's always available: with
// a selection it carries the highlighted passage as context, without one it
// sends a document-scoped comment. Typing here never spawns a separate popover —
// the input is inline. It shares its field with the chat composer; the
// difference is the document context wrapped around whatever it sends.
export const DocumentCommentBar = memo(function DocumentCommentBar({
  selectionText,
  imageRef,
  onSend,
  secondaryAction,
  onClearSelection,
  variant = "standalone",
  insetX = 0,
}: DocumentCommentBarProps) {
  const styles = useThemedStyles(makeStyles);
  // The draft lives in the editor store, not local state, so an AI revise that
  // reloads the document mid-typing can't wipe what the user has typed. Worst
  // case the highlighted reference clears; the text stays put.
  const { t } = useI18n();
  const comment = useEditorStore((s) => s.commentDraft);
  const setComment = useEditorStore((s) => s.setCommentDraft);
  const pending = usePendingImages();
  const composerName = useComposerName();
  const basePlaceholder = useComposerPlaceholder();
  const connectionStatus = useActiveConnectionStatus();
  const localApiReady = useLocalApiReady();
  // The document bar reports the same states as the chat composer: no model key,
  // offline, connecting. Typing into a field that cannot send reads as a bug.
  const canCompose = connectionStatus === "connected" && localApiReady;
  const placeholder = localApiReady
    ? basePlaceholder
    : t("chat.notConfigured", { name: composerName });
  const backendKind = useConnectionStore((state) => state.client?.kind);
  // All three backends accept images now: OpenCode natively, the local harness
  // as model content parts, and Paseo as base64 images on the message request.
  // A run in flight queues the comment like a chat message.
  const canAttach = (backendKind === "opencode" || backendKind === "local" || backendKind === "paseo");
  const hasSelection = !!selectionText && selectionText.trim().length > 0;
  const hasImageRef = !!imageRef;
  // Either kind of reference (text, asset, or an attached image) lets an empty
  // comment through with a default instruction.
  const hasRef = hasSelection || hasImageRef || pending.images.length > 0;
  const sendDisabled = !comment.trim() && !hasRef;

  const submit = async () => {
    if (sendDisabled) return;
    const trimmed = comment.trim();
    const attachments = toBackendAttachments(pending.images);
    try {
      await onSend(trimmed, attachments);
      setComment("");
      pending.clear();
    } catch {
      // Keep the draft and the images when the send fails.
    }
  };

  // Same Enter-to-send behaviour as the chat composer: intercept before the
  // web textarea inserts a newline, and leave IME composition alone.
  const handleKeyPress = (e: {
    nativeEvent: { key?: string; shiftKey?: boolean; isComposing?: boolean; keyCode?: number };
    preventDefault?: () => void;
  }) => {
    if (!isWeb) return;
    const ne = e.nativeEvent;
    if (ne.key === "Enter" && !ne.shiftKey && !ne.isComposing && ne.keyCode !== 229) {
      e.preventDefault?.();
      void submit();
    }
  };

  const submitSecondary = async () => {
    if (sendDisabled || !secondaryAction) return;
    const trimmed = comment.trim();
    const attachments = toBackendAttachments(pending.images);
    try {
      await secondaryAction.onSend(trimmed, attachments);
      setComment("");
      pending.clear();
    } catch {
      // Keep the draft and the images when the send fails.
    }
  };

  return (
    <View style={variant === "embedded" ? styles.barEmbedded : styles.bar}>
      {/*
        The chip floats above the composer instead of taking a row inside it.
        A row inside changes the dock's height, which resizes the document or
        book behind it: a WebView renderer re-paginates at the current spot, and
        in a paged EPUB that reads as the page turning by itself the moment a
        selection starts or is cleared.
      */}
      {hasSelection || hasImageRef ? (
        <View
          style={[
            styles.chipFloat,
            insetX > 0
              ? { left: -insetX, right: -insetX, paddingHorizontal: insetX }
              : null,
          ]}
          pointerEvents="box-none"
        >
          {hasSelection ? (
            <View style={styles.chipRow}>
              <Text style={styles.chipQuote}>“</Text>
              <Text style={styles.chipText} numberOfLines={1}>
                {selectionText}
              </Text>
              {onClearSelection ? (
                <PressableRow onPress={onClearSelection} hitSlop={8} haptic="light" scale={0.9}>
                  <Text style={styles.chipClear}>✕</Text>
                </PressableRow>
              ) : null}
            </View>
          ) : (
            <View style={[styles.chipRow, styles.chipRowAsset]}>
              <Text style={styles.chipAssetIcon}>
                {imageRef!.kind === "whiteboard" ? "▧" : "▦"}
              </Text>
              <Text style={[styles.chipText, styles.chipTextAsset]} numberOfLines={1}>
                {imageRef!.label}
              </Text>
              {onClearSelection ? (
                <PressableRow onPress={onClearSelection} hitSlop={8} haptic="light" scale={0.9}>
                  <Text style={[styles.chipClear, styles.chipClearAsset]}>✕</Text>
                </PressableRow>
              ) : null}
            </View>
          )}
        </View>
      ) : null}
      <ComposerField
        variant={variant}
        value={comment}
        onChangeText={setComment}
        onSend={() => void submit()}
        onKeyPress={handleKeyPress}
        placeholder={placeholder}
        editable={canCompose}
        sendDisabled={sendDisabled || !canCompose}
        images={pending.images}
        onRemoveImage={pending.remove}
        onPickImage={pending.pick}
        attachDisabled={!canAttach}
        pickingImage={pending.picking}
        secondaryAction={
          secondaryAction
            ? { label: secondaryAction.label, onPress: () => void submitSecondary(), disabled: sendDisabled }
            : undefined
        }
      />
    </View>
  );
});

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  bar: {
    paddingHorizontal: THEME.spacing.md,
    paddingTop: THEME.spacing.sm,
    paddingBottom: THEME.spacing.md,
    backgroundColor: "transparent",
    gap: THEME.spacing.xs,
  },
  // Inside the dock: no outer padding/background (the dock provides both), and
  // the input pill is flat (no shadow/border) since it shares the dock card.
  barEmbedded: {
    gap: THEME.spacing.xs,
  },
  // Anchored above the bar so the bar keeps one height whether or not a
  // passage is selected. Nothing behind it may be resized by a selection.
  // It carries the bar's own surface colour and bleeds to the host's edges
  // (insetX), so it reads as part of that surface rather than a floating,
  // see-through pill over the page.
  chipFloat: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: "100%",
    paddingTop: THEME.spacing.xs,
    paddingBottom: THEME.spacing.xs,
    backgroundColor: theme.colors.background,
  },
  chipRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    alignSelf: "flex-start",
    maxWidth: "100%",
    // The document paints a highlighted passage with the annotation pair, so
    // the chip uses the same tint: pale yellow in light mode, and the page's
    // translucent yellow in dark mode, where a solid fill would read as brown.
    backgroundColor: theme.colors.selectionFill,
    borderRadius: THEME.radii.full,
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: 5,
    marginLeft: THEME.spacing.xs,
  },
  chipQuote: {
    fontSize: 15,
    color: theme.colors.toolWarningDeep,
    fontWeight: "700",
  },
  chipText: {
    flexShrink: 1,
    fontSize: 14,
    color: theme.colors.toolWarningDeep,
  },
  chipClear: {
    fontSize: 13,
    color: theme.colors.toolWarningStrong,
    fontWeight: "600",
    paddingLeft: 4,
  },
  // Asset (image / whiteboard) reference chip — a neutral slate tint to read
  // distinctly from the yellow text-selection chip.
  chipRowAsset: {
    backgroundColor: theme.colors.surface,
  },
  chipAssetIcon: {
    fontSize: 15,
    color: theme.colors.toolText,
  },
  chipTextAsset: {
    color: theme.colors.toolTextStrong,
  },
  chipClearAsset: {
    color: theme.colors.toolText,
  },
});
