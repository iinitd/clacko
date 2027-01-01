import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import {
  ComposerField,
  toBackendAttachments,
  useComposerName,
  useComposerPlaceholder,
  usePendingImages,
} from "./ComposerField";
import { PressableRow, hapticTap } from "./PressableRow";
import { useEditorStore, type CommentBarBridge } from "../stores/editor-store";
import {
  composerScopeKeyFor,
  useComposerScopeStore,
} from "../stores/composer-scope-store";
import { useActiveConnectionStatus, useConnectionStore, useLocalApiReady } from "../stores/connection-store";
import { useSessionStore } from "../stores/session-store";
import { useCachedTranscript } from "../stores/transcript-cache-store";
import type { BackendAttachment } from "../backend";
import { THEME } from "../styles/theme";
import { isWeb } from "../constants/platform";
import { useI18n } from "../i18n";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

const NOOP_SEND = async (_comment: string, _attachments?: BackendAttachment[]) => {};

function bridgeHasReference(bridge: CommentBarBridge | null): boolean {
  return Boolean(
    bridge && ((bridge.selectionText ?? "").trim().length > 0 || bridge.imageRef),
  );
}

/**
 * The one composer on a phone. The document page and the chat page used to own
 * a composer each, so the box slid away with the page and a draft typed on one
 * page was invisible on the other. This one lives outside the pager and holds
 * the single draft, attachment strip, queue and send state; only what "send"
 * means follows the page — a comment on the document, or a message to the agent.
 */
export const SharedComposer = memo(function SharedComposer({
  page,
  contextPrefix,
}: {
  /** 0 = document, 1 = conversation. */
  page: number;
  /** Extra context prepended to a chat message, e.g. the open Folio. */
  contextPrefix?: string | null;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();

  const activeConnectionId = useConnectionStore((state) => state.activeConnectionId);
  const sessionCwd = useSessionStore((state) => state.cwd);
  const sessionWorkspaceId = useSessionStore((state) => state.workspaceId);
  const sessionKind = useSessionStore((state) => state.kind);
  const sessionBotId = useSessionStore((state) => state.botId);
  const scopeKey = composerScopeKeyFor({
    connectionId: activeConnectionId,
    cwd: sessionCwd,
    workspaceId: sessionWorkspaceId,
    kind: sessionKind,
    botId: sessionBotId,
  }) ?? "no-scope";

  // The whole composer block follows the active workspace or bot: each keeps
  // its own draft, attached images, selection/reference chip and model choice.
  const text = useComposerScopeStore((state) => state.drafts[scopeKey] ?? "");
  const setText = useCallback(
    (draft: string) => useComposerScopeStore.getState().setDraft(scopeKey, draft),
    [scopeKey],
  );
  const liveBridge = useEditorStore((state) => state.commentBridge);
  const cachedChip = useComposerScopeStore((state) => state.chips[scopeKey] ?? null);
  const bridgeState = useRef<{
    scope: string;
    observed: CommentBarBridge | null;
    current: CommentBarBridge | null;
  }>({ scope: scopeKey, observed: liveBridge, current: liveBridge });
  const pendingChipSaves = useRef<Array<{ scope: string; bridge: CommentBarBridge }>>([]);
  if (bridgeState.current.scope !== scopeKey) {
    const previous = bridgeState.current;
    if (bridgeHasReference(previous.current)) {
      pendingChipSaves.current.push({ scope: previous.scope, bridge: previous.current! });
    }
    // The bridge still in the store at this moment belongs to the outgoing
    // renderer; a new renderer will publish the incoming scope's bridge.
    bridgeState.current = { scope: scopeKey, observed: liveBridge, current: null };
  } else if (bridgeState.current.observed !== liveBridge) {
    bridgeState.current.observed = liveBridge;
    bridgeState.current.current = liveBridge;
    if (bridgeHasReference(liveBridge)) {
      pendingChipSaves.current.push({ scope: scopeKey, bridge: liveBridge! });
    }
  }
  useEffect(() => {
    const pendingSaves = pendingChipSaves.current;
    if (pendingSaves.length === 0) return;
    pendingChipSaves.current = [];
    for (const entry of pendingSaves) {
      useComposerScopeStore.getState().setChip(entry.scope, entry.bridge);
    }
  }, [scopeKey, liveBridge]);
  const scopedLiveBridge = bridgeState.current.current;
  const activeBridge =
    scopedLiveBridge && bridgeHasReference(scopedLiveBridge)
      ? scopedLiveBridge
      : cachedChip ?? scopedLiveBridge ?? null;
  const bridge = useMemo<CommentBarBridge | null>(() => {
    if (!activeBridge) return null;
    return {
      ...activeBridge,
      onSend: async (comment, attachments) => {
        await activeBridge.onSend(comment, attachments);
        useComposerScopeStore.getState().clearChip(scopeKey);
      },
      onClearSelection: activeBridge.onClearSelection
        ? () => {
            useComposerScopeStore.getState().clearChip(scopeKey);
            activeBridge.onClearSelection?.();
          }
        : undefined,
    };
  }, [activeBridge, scopeKey]);
  const pending = usePendingImages(scopeKey);

  const sendMessage = useSessionStore((state) => state.sendMessage);
  const cancelAgent = useSessionStore((state) => state.cancelAgent);
  const isStreaming = useSessionStore((state) => state.isStreaming);
  const agentId = useSessionStore((state) => state.agentId);
  const queued = useSessionStore((state) => state.queued);
  const removeQueued = useSessionStore((state) => state.removeQueued);
  const editQueued = useSessionStore((state) => state.editQueued);
  const sendQueuedNow = useSessionStore((state) => state.sendQueuedNow);
  const hasLiveTranscript = useSessionStore(
    (state) => state.tail.length > 0 || state.head.length > 0,
  );
  const cachedTranscript = useCachedTranscript(activeConnectionId, agentId);

  const connectionStatus = useActiveConnectionStatus();
  const localApiReady = useLocalApiReady();
  const backendKind = useConnectionStore((state) => state.client?.kind);
  const composerName = useComposerName();
  const basePlaceholder = useComposerPlaceholder();

  const [editingQueuedId, setEditingQueuedId] = useState<string | null>(null);
  const [editingQueuedText, setEditingQueuedText] = useState("");

  const onDocument = page === 0;
  const showingCachedTranscript =
    !hasLiveTranscript &&
    cachedTranscript !== null &&
    (cachedTranscript.tail.length > 0 || cachedTranscript.head.length > 0) &&
    (!agentId || cachedTranscript.agentId === agentId);
  // A comment only needs a working connection; a message also needs a session
  // to land in.
  const canCompose =
    connectionStatus === "connected" &&
    localApiReady &&
    (onDocument || (Boolean(agentId) && !showingCachedTranscript));

  // The passage and asset references belong to the document, but the chip is
  // part of the one composer: it stays visible on either page, and switching
  // pages no longer hides the context the next send would carry.
  const selectionText = bridge?.selectionText ?? null;
  const imageRef = bridge?.imageRef ?? null;
  const hasSelection = !!selectionText && selectionText.trim().length > 0;
  const hasImageRef = !!imageRef;
  // A reference or an attached image lets an empty comment through.
  const hasRef = hasSelection || hasImageRef || pending.images.length > 0;
  // With a passage (or an asset) up, the send is a comment on it wherever the
  // reader is. Without one the page decides: a document comment, or a message.
  const documentSend = onDocument || hasSelection || hasImageRef;
  const sendDisabled = !text.trim() && !hasRef;
  // A run in flight no longer blocks picking an image: it waits in the queue
  // with its message and goes out when the turn ends, same as the chat input.
  const canAttach = (backendKind === "opencode" || backendKind === "local" || backendKind === "paseo" || backendKind === "clacko") && canCompose;
  const placeholder = localApiReady
    ? basePlaceholder
    : t("chat.notConfigured", { name: composerName });

  async function handleSend() {
    if (sendDisabled || !canCompose) return;
    const trimmed = text.trim();
    const attachments = toBackendAttachments(pending.images);
    const draft = text;
    const images = pending.images;
    // Clear first: the transcript and the annotation both show the moment the
    // send starts, and an upload holds the request open for a moment.
    setText("");
    pending.clear();
    try {
      if (documentSend) {
        await (bridge?.onSend ?? NOOP_SEND)(trimmed, attachments);
      } else {
        const prefix = contextPrefix?.trim();
        const message = prefix ? (trimmed ? `${prefix}\n\n${trimmed}` : prefix) : trimmed;
        await sendMessage(message, attachments);
      }
    } catch (error) {
      setText(draft);
      pending.restore(images);
      if (!documentSend) {
        Alert.alert(
          attachments ? t("chat.messageImageNotSent") : t("chat.messageNotSent"),
          error instanceof Error ? error.message : t("chat.tryAgain"),
        );
      }
    }
  }

  async function handleCancel() {
    try {
      await cancelAgent();
    } catch {
      // Nothing to report: the run is already gone.
    }
  }

  // Enter sends, never a newline; Shift+Enter still adds one, and an IME
  // composition passes through so committing candidates does not send.
  function handleKeyPress(event: {
    nativeEvent: { key?: string; shiftKey?: boolean; isComposing?: boolean; keyCode?: number };
    preventDefault?: () => void;
  }) {
    if (!isWeb) return;
    const native = event.nativeEvent;
    if (native.key === "Enter" && !native.shiftKey && !native.isComposing && native.keyCode !== 229) {
      event.preventDefault?.();
      void handleSend();
    }
  }

  // The renderer's alternate send (if it offers one) belongs to the document
  // context, so it follows the same rule as the send: a reference or the
  // document page.
  const secondary = documentSend ? bridge?.secondaryAction : undefined;
  const chipVisible = hasSelection || hasImageRef;

  const submitSecondary = async () => {
    if (sendDisabled || !secondary) return;
    const trimmed = text.trim();
    const attachments = toBackendAttachments(pending.images);
    try {
      await secondary.onSend(trimmed, attachments);
      setText("");
      pending.clear();
    } catch {
      // Keep the draft and the images when the send fails.
    }
  };

  return (
    <View style={styles.container}>
      {queued.length > 0 ? (
        <View style={styles.queueList}>
          <Text style={styles.queueTitle}>{t("chat.queued")}</Text>
          {queued.map((item) => {
            const editing = editingQueuedId === item.id;
            return (
              <View key={item.id} style={styles.queueChip}>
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
                      {item.text.trim() ||
                        (item.attachments?.length
                          ? item.attachments.length === 1
                            ? "Image"
                            : `${item.attachments.length} images`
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
                          if (trimmed) editQueued(item.id, trimmed);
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
                          setEditingQueuedId(item.id);
                          setEditingQueuedText(item.text);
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
                          void sendQueuedNow(item.id);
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
                      if (editingQueuedId === item.id) {
                        setEditingQueuedId(null);
                        setEditingQueuedText("");
                      }
                      removeQueued(item.id);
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
      {/*
        The chip takes a row in the dock above the composer, so the page body
        (the document / chat card) shrinks by the same height and the chip
        never covers the card's bottom edge. EPUB paged relayouts handle the
        height change on their own via clackoRelayout.
      */}
      {chipVisible ? (
        <View pointerEvents="box-none">
          {hasSelection ? (
            <View style={styles.chipRow}>
              <Text style={styles.chipQuote}>“</Text>
              <Text style={styles.chipText} numberOfLines={1}>
                {selectionText}
              </Text>
              {bridge?.onClearSelection ? (
                <PressableRow
                  onPress={bridge.onClearSelection}
                  hitSlop={8}
                  haptic="light"
                  scale={0.9}
                >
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
              {bridge?.onClearSelection ? (
                <PressableRow
                  onPress={bridge.onClearSelection}
                  hitSlop={8}
                  haptic="light"
                  scale={0.9}
                >
                  <Text style={[styles.chipClear, styles.chipClearAsset]}>✕</Text>
                </PressableRow>
              ) : null}
            </View>
          )}
        </View>
      ) : null}
      <ComposerField
        variant="embedded"
        value={text}
        onChangeText={setText}
        onSend={() => void handleSend()}
        onKeyPress={handleKeyPress}
        placeholder={placeholder}
        editable={canCompose}
        sendDisabled={sendDisabled || !canCompose}
        images={pending.images}
        onRemoveImage={pending.remove}
        onPickImage={pending.pick}
        attachDisabled={!canAttach}
        pickingImage={pending.picking}
        onStop={handleCancel}
        stopVisible={isStreaming}
        secondaryAction={
          secondary
            ? {
                label: secondary.label,
                onPress: () => void submitSecondary(),
                disabled: sendDisabled,
              }
            : undefined
        }
      />
    </View>
  );
});

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  // Top lead-in is 10pt above the chip or, with no chip, above the input; the
  // gaps between chip / input / model pill are 6pt.
  container: {
    gap: 6,
    paddingTop: 10,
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

  // Same compact scale as the model selector pill: 8pt side padding, 3pt
  // vertical padding, 11px/500 text.
  chipRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    alignSelf: "flex-start",
    maxWidth: "100%",
    backgroundColor: theme.colors.selectionFill,
    borderRadius: THEME.radii.full,
    paddingHorizontal: THEME.spacing.sm,
    paddingVertical: 3,
    marginLeft: THEME.spacing.xs,
  },
  chipQuote: {
    fontSize: 12,
    color: theme.colors.toolWarningDeep,
    fontWeight: "700",
  },
  chipText: {
    flexShrink: 1,
    fontSize: 11,
    fontWeight: "500",
    color: theme.colors.toolWarningDeep,
  },
  chipClear: {
    fontSize: 11,
    color: theme.colors.toolWarningStrong,
    fontWeight: "600",
    paddingLeft: 4,
  },
  chipRowAsset: {
    backgroundColor: theme.colors.surface,
  },
  chipAssetIcon: {
    fontSize: 12,
    color: theme.colors.toolText,
  },
  chipTextAsset: {
    color: theme.colors.toolTextStrong,
  },
  chipClearAsset: {
    color: theme.colors.toolText,
  },
});
