import { memo, useState } from "react";
import { Alert, View, Text, TouchableOpacity, StyleSheet, TextInput } from "react-native";
import { useSessionStore } from "../stores/session-store";
import { useActiveConnectionStatus, useConnectionStore, useLocalApiReady } from "../stores/connection-store";
import { useCachedTranscript } from "../stores/transcript-cache-store";
import {
  ComposerField,
  toBackendAttachments,
  useComposerName,
  useComposerPlaceholder,
  usePendingImages,
} from "../components/ComposerField";
import { hapticTap } from "../components/PressableRow";
import { THEME } from "../styles/theme";
import { isWeb } from "../constants/platform";
import { useI18n } from "../i18n";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

export const ChatInput = memo(function ChatInput({
  // "standalone" (default) draws its own bordered footer for the desktop chat
  // pane. "embedded" drops the top border / background so it can sit inside the
  // mobile floating dock, which already supplies the surface.
  variant = "standalone",
}: {
  variant?: "standalone" | "embedded";
} = {}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  const sendMessage = useSessionStore((state) => state.sendMessage);
  const cancelAgent = useSessionStore((state) => state.cancelAgent);
  const isStreaming = useSessionStore((state) => state.isStreaming);
  const agentId = useSessionStore((state) => state.agentId);
  const queued = useSessionStore((s) => s.queued);
  const removeQueued = useSessionStore((s) => s.removeQueued);
  const editQueued = useSessionStore((s) => s.editQueued);
  const sendQueuedNow = useSessionStore((s) => s.sendQueuedNow);
  const [text, setText] = useState("");
  const [editingQueuedId, setEditingQueuedId] = useState<string | null>(null);
  const [editingQueuedText, setEditingQueuedText] = useState("");
  const pending = usePendingImages();
  const placeholder = useComposerPlaceholder();
  const composerName = useComposerName();
  const backendKind = useConnectionStore((state) => state.client?.kind);
  const activeConnectionId = useConnectionStore((state) => state.activeConnectionId);
  const connectionStatus = useActiveConnectionStatus();
  const localApiReady = useLocalApiReady();
  const hasLiveTranscript = useSessionStore((state) => state.tail.length > 0 || state.head.length > 0);
  const cachedTranscript = useCachedTranscript(activeConnectionId, agentId);
  const showingCachedTranscript =
    !hasLiveTranscript &&
    cachedTranscript !== null &&
    (cachedTranscript.tail.length > 0 || cachedTranscript.head.length > 0) &&
    (!agentId || cachedTranscript.agentId === agentId);
  const canCompose =
    Boolean(agentId) &&
    connectionStatus === "connected" &&
    localApiReady &&
    !showingCachedTranscript;
  // A turn in flight no longer blocks picking an image: it waits in the queue
  // with its message and goes out when the run ends. OpenCode accepts images
  // natively, the local harness forwards them as content parts, and the Paseo
  // daemon takes base64 images on its message request.
  const canAttach = (backendKind === "opencode" || backendKind === "local" || backendKind === "paseo" || backendKind === "clacko") && canCompose;

  async function handleSend() {
    const trimmed = text.trim();
    const outgoing = toBackendAttachments(pending.images);
    if ((!trimmed && !outgoing) || !canCompose) return;

    // Clear the composer first: the transcript shows the message as soon as
    // sendMessage starts, and an image upload keeps the request busy for a
    // moment. Clearing afterwards left the same text in both places.
    const draft = text;
    const images = pending.images;
    setText("");
    pending.clear();
    try {
      // sendMessage transparently queues the message if a turn is already
      // running, so the user can fire off several in a row.
      await sendMessage(trimmed, outgoing);
    } catch (error) {
      // Put the draft and the images back so a failed send can be retried.
      setText(draft);
      pending.restore(images);
      Alert.alert(
        outgoing ? t("chat.messageImageNotSent") : t("chat.messageNotSent"),
        error instanceof Error ? error.message : t("chat.tryAgain"),
      );
    }
  }

  async function handleCancel() {
    try {
      await cancelAgent();
    } catch {
      // Ignore
    }
  }

  // Enter sends; it never inserts a newline. On web we intercept the keydown
  // before react-native-web's textarea inserts the "\n" (and skip while an IME
  // composition is active, so committing Chinese/Japanese candidates with Enter
  // doesn't fire a send). Shift+Enter still adds a newline. On native the same
  // behaviour comes from submitBehavior="submit" (Enter submits, keeps focus,
  // no newline), wired on the TextInput below.
  function handleKeyPress(e: {
    nativeEvent: { key?: string; shiftKey?: boolean; isComposing?: boolean; keyCode?: number };
    preventDefault?: () => void;
  }) {
    if (!isWeb) return;
    const ne = e.nativeEvent;
    if (ne.key === "Enter" && !ne.shiftKey && !ne.isComposing && ne.keyCode !== 229) {
      e.preventDefault?.();
      void handleSend();
    }
  }

  return (
    <View style={variant === "embedded" ? styles.containerEmbedded : styles.container}>
      {queued.length > 0 ? (
        <View style={styles.queueList}>
          <Text style={styles.queueTitle}>{t("chat.queued")}</Text>
          {queued.map((q, index) => {
            const editing = editingQueuedId === q.id;
            return (
              <View key={q.id} style={styles.queueChip}>
                <View style={styles.queueChipBody}>
                  {editing ? (
                    <TextInput
                      style={styles.queueEditInput}
                      value={editingQueuedText}
                      onChangeText={setEditingQueuedText}
                      multiline
                      autoFocus
                      placeholder={t("chat.editQueued")}
                      placeholderTextColor={theme.colors.textMuted}
                    />
                  ) : (
                    <Text style={styles.queueChipText} numberOfLines={3}>
                      {q.text.trim() ||
                        (q.attachments?.length
                          ? q.attachments.length === 1
                            ? "Image"
                            : `${q.attachments.length} images`
                          : "")}
                    </Text>
                  )}
                </View>
                <View style={styles.queueActions}>
                  {editing ? (
                    <>
                      <TouchableOpacity
                        style={styles.queueAction}
                        onPress={() => {
                          hapticTap("light");
                          const trimmed = editingQueuedText.trim();
                          if (trimmed) editQueued(q.id, trimmed);
                          setEditingQueuedId(null);
                          setEditingQueuedText("");
                        }}
                        accessibilityRole="button"
                        accessibilityLabel={t("chat.saveQueued")}
                      >
                        <Text style={styles.queueActionText}>{t("common.save")}</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={styles.queueAction}
                        onPress={() => {
                          hapticTap("light");
                          setEditingQueuedId(null);
                          setEditingQueuedText("");
                        }}
                        accessibilityRole="button"
                        accessibilityLabel={t("chat.cancelQueued")}
                      >
                        <Text style={styles.queueActionText}>{t("common.cancel")}</Text>
                      </TouchableOpacity>
                    </>
                  ) : (
                    <>
                      <TouchableOpacity
                        style={styles.queueAction}
                        onPress={() => {
                          hapticTap("light");
                          setEditingQueuedId(q.id);
                          setEditingQueuedText(q.text);
                        }}
                        accessibilityRole="button"
                        accessibilityLabel={t("chat.editQueued")}
                      >
                        <Text style={styles.queueActionText}>{t("common.edit")}</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={styles.queueAction}
                        onPress={() => {
                          hapticTap("light");
                          void sendQueuedNow(q.id);
                        }}
                        accessibilityRole="button"
                        accessibilityLabel={t("chat.sendQueuedNow")}
                      >
                        <Text style={styles.queueActionText}>{t("chat.sendNow")}</Text>
                      </TouchableOpacity>
                    </>
                  )}
                  <TouchableOpacity
                    style={styles.queueRemove}
                    onPress={() => {
                      hapticTap("light");
                      if (editingQueuedId === q.id) {
                        setEditingQueuedId(null);
                        setEditingQueuedText("");
                      }
                      removeQueued(q.id);
                    }}
                    hitSlop={8}
                    accessibilityLabel={t("chat.removeQueued")}
                  >
                    <Text style={styles.queueRemoveText}>×</Text>
                  </TouchableOpacity>
                </View>
              </View>
            );
          })}
        </View>
      ) : null}
      <ComposerField
        variant={variant}
        value={text}
        onChangeText={setText}
        onSend={handleSend}
        onKeyPress={handleKeyPress}
        placeholder={localApiReady ? placeholder : t("chat.notConfigured", { name: composerName })}
        editable={canCompose}
        images={pending.images}
        onRemoveImage={pending.remove}
        onPickImage={pending.pick}
        attachDisabled={!canAttach}
        pickingImage={pending.picking}
        onStop={handleCancel}
        stopVisible={isStreaming}
      />
    </View>
  );
});

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  container: {
    paddingHorizontal: THEME.spacing.lg,
    paddingVertical: THEME.spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.borderSoft,
    backgroundColor: theme.colors.backgroundSecondary,
  },
  // Inside the dock: no chrome (the dock card owns the surface/border).
  containerEmbedded: {
    gap: THEME.spacing.xs,
  },
  queueList: {
    gap: 8,
    marginBottom: THEME.spacing.sm,
  },
  queueTitle: {
    fontSize: 11,
    fontWeight: "600",
    letterSpacing: 0.08,
    textTransform: "uppercase",
    color: theme.colors.textMuted,
    marginBottom: 2,
  },
  // Waiting messages echo the transcript: a bubble on your side of the
  // conversation, in grey because it has not gone out yet.
  queueChip: {
    alignSelf: "stretch",
    flexDirection: "row",
    alignItems: "flex-start",
    gap: THEME.spacing.sm,
    backgroundColor: theme.colors.surface,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    paddingLeft: THEME.spacing.md,
    paddingRight: 8,
    paddingVertical: 8,
  },
  queueChipBody: {
    flex: 1,
    gap: 4,
  },
  queueChipText: {
    fontSize: 14,
    lineHeight: 20,
    color: theme.colors.textSecondary,
  },
  queueEditInput: {
    minHeight: 40,
    fontSize: 14,
    lineHeight: 20,
    color: theme.colors.text,
    padding: 0,
  },
  queueActions: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: 6,
    maxWidth: 190,
  },
  queueAction: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    backgroundColor: theme.colors.backgroundSecondary,
  },
  queueActionText: {
    fontSize: 12,
    fontWeight: "500",
    color: theme.colors.textSecondary,
  },
  queueRemove: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.iconDisabledSoft,
  },
  queueRemoveText: {
    fontSize: 17,
    lineHeight: 17,
    color: theme.colors.textSecondary,
    fontWeight: "600",
  },
});
