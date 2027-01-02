import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  Alert,
  Animated,
  Switch,
  Easing,
  Pressable,
  TextInput,
  TouchableOpacity,
  useWindowDimensions,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import {
  isSessionRestoreSuperseded,
  useSessionStore,
} from "../stores/session-store";
import { useEditorStore } from "../stores/editor-store";
import { selectActiveConnectionState, useActiveConnectionState, useConnectionStore, useLocalApiReady } from "../stores/connection-store";
import {
  catalogItemKey,
  useBackendCatalog,
  useBackendCatalogStore,
  type BackendCatalogEntry,
} from "../stores/backend-catalog-store";
import { usePreferencesStore } from "../stores/preferences-store";
import { useProvidersStore } from "../stores/providers-store";
import { composerScopeKeyFor, useComposerScopeStore } from "../stores/composer-scope-store";
import { localProviderLabelForId } from "../backend/local/presets";
import { useCachedTranscript } from "../stores/transcript-cache-store";
import { useQuietProcess, useWorkspaceStore } from "../stores/workspace-store";
import { t as translate, useI18n } from "../i18n";
import { useTheme, useThemedStyles, ThemeDefinition } from "../styles/use-appearance";
import { useWriterOpeningStore } from "../stores/writer-opening-store";
import { agentActivityKey, useAgentActivityStore } from "../stores/agent-activity-store";
import { normalizeWorkspaceCwd } from "../stores/workspace-session-key";
import { ActivityRow, ActivitySheet, ChatMessageItem } from "./ChatMessageItem";
import { GeneratedHtmlCard } from "./GeneratedHtmlCard";
import { ActivityDot, TypingDots } from "../components/TypingDots";
import { BotAvatar, type BotAvatarId } from "../components/BotAvatar";
import { BotEditFields } from "../components/BotEditFields";
import { ChatInput } from "./ChatInput";
import { PromptDialog } from "../components/PromptDialog";
import { HalfSheet } from "../components/HalfSheet";
import { RingSpinner } from "../components/RingSpinner";
import {
  ModelSwitcher,
  ProviderModelPickerModal,
  type ProviderModelSelection,
} from "./ModelSwitcher";
import { SessionUsageRow } from "./SessionUsageRow";
import Svg, { Circle, Defs, LinearGradient, RadialGradient, Rect, Stop } from "react-native-svg";
import { Icon } from "../components/Icon";
import { PressableRow, hapticTap } from "../components/PressableRow";
import { showToast } from "../components/Toast";
import { ConnectionBanner, type ConnectionBannerStatus } from "../components/ConnectionBanner";
import { THEME } from "../styles/theme";
import type { StreamItem, ThoughtItem, ToolCallItem } from "../types/stream";
import type { BackendAgentEntry } from "../backend";

// A run of consecutive tool calls collapses into a single activity row that
// only reports the step count and what the latest step is doing, instead of
// stacking one bulky row per call.
type DisplayRow =
  | { type: "item"; key: string; item: StreamItem }
  | { type: "activity"; key: string; items: Array<ThoughtItem | ToolCallItem> }
  | { type: "html"; key: string; item: ToolCallItem }
  // Shown between sending and the first streamed step, so the turn never looks
  // like it was swallowed. Quiet workspaces show only the dots, and a press
  // opens the process that is hidden from the transcript.
  | { type: "pending"; key: string; quiet: boolean }
  // The session opened but its history is still being read.
  | { type: "loading"; key: string };

function groupRows(items: StreamItem[], quietProcess = false): DisplayRow[] {
  const rows: DisplayRow[] = [];
  let run: Array<ThoughtItem | ToolCallItem> = [];

  const flushRun = () => {
    if (run.length === 0) return;
    // Key the run by its first step, not its newest. Appending a tool call or
    // thought used to change the key, remount ActivityRow and close its sheet
    // while the agent was still streaming.
    const first = run[0]!;
    rows.push({ type: "activity", key: `activity-${first.id}`, items: run });
    run = [];
  };

  for (const item of items) {
    // The local show_html tool renders a rich card instead of a process row.
    if (item.kind === "tool_call" && item.name === "show_html" && item.input !== undefined) {
      flushRun();
      rows.push({ type: "html", key: item.id, item });
      continue;
    }
    // Reasoning and tool calls are one continuous activity stream: the agent
    // thinks, acts, thinks again, and the transcript reads better as one row.
    if (item.kind === "thought" || item.kind === "tool_call") {
      if (!quietProcess) run.push(item);
      continue;
    }
    flushRun();
    rows.push({ type: "item", key: item.id, item });
  }
  flushRun();
  return rows;
}

interface TimelineSnapshot {
  tail: StreamItem[];
  head: StreamItem[];
}

// Streaming providers can emit several timeline fragments inside one browser
// frame. Keep the canonical store lossless, but coalesce the visual transcript
// to at most one React update per frame so typing, scrolling, and drawer input
// stay responsive while a reply is arriving.
function useRenderTimeline(): TimelineSnapshot {
  const [timeline, setTimeline] = useState<TimelineSnapshot>(() => {
    const state = useSessionStore.getState();
    return { tail: state.tail, head: state.head };
  });

  useEffect(() => {
    let latest: TimelineSnapshot = timeline;
    let frame: number | null = null;

    const commit = () => {
      frame = null;
      const next = latest;
      setTimeline((current) =>
        current.tail === next.tail && current.head === next.head ? current : next,
      );
    };

    const schedule = () => {
      if (Platform.OS !== "web" || typeof window === "undefined") {
        commit();
        return;
      }
      if (frame === null) frame = window.requestAnimationFrame(commit);
    };

    const unsubscribe = useSessionStore.subscribe(
      (state) => ({ tail: state.tail, head: state.head }),
      (next) => {
        latest = next;
        schedule();
      },
      {
        equalityFn: (left, right) => left.tail === right.tail && left.head === right.head,
      },
    );

    const current = useSessionStore.getState();
    if (current.tail !== latest.tail || current.head !== latest.head) {
      latest = { tail: current.tail, head: current.head };
      schedule();
    }

    return () => {
      unsubscribe();
      if (frame !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(frame);
      }
    };
    // The subscription owns subsequent snapshots; it must be installed once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return timeline;
}

const PendingRow = memo(function PendingRow({
  quiet,
  onOpenActivity,
}: {
  quiet: boolean;
  onOpenActivity?: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  if (quiet) {
    return (
      <PressableRow
        style={styles.pendingRowQuiet}
        pressTint={false}
        pressedStyle={styles.pendingRowQuietPressed}
        onPress={() => onOpenActivity?.()}
        onLongPress={() => onOpenActivity?.()}
        delayLongPress={300}
        haptic="light"
        scale={false}
        accessibilityRole="button"
        accessibilityLabel={t("chat.showActivity")}
      >
        <TypingDots color={theme.colors.activityMuted} />
      </PressableRow>
    );
  }
  // The activity list names this step "THINKING" in every locale; the live
  // placeholder uses the same word instead of translating it.
  return (
    <View style={styles.pendingRow} accessible={false}>
      <ActivityDot running color={theme.colors.activityMuted} />
      <Text style={styles.pendingLabel}>THINKING</Text>
    </View>
  );
});

/**
 * A local workspace with no model key: chat cannot run. Same shape as the
 * document page's empty state, with the one action that fixes it.
 */
const LocalSetupFallback = memo(function LocalSetupFallback() {
  const styles = useThemedStyles(makeStyles);
  const { t } = useI18n();
  return (
    <View style={styles.setupFallback}>
      <Text style={styles.setupHint}>{t("content.noApiHint")}</Text>
      <PressableRow
        style={styles.setupPill}
        onPress={() => {
          hapticTap("light");
          useEditorStore.getState().requestSettings();
        }}
        haptic="light"
        scale={false}
        accessibilityRole="button"
        accessibilityLabel={t("content.configureModel")}
      >
        <Text style={styles.setupPillText}>{t("content.configureModel")}</Text>
      </PressableRow>
    </View>
  );
});

const LoadingRow = memo(function LoadingRow() {
  const styles = useThemedStyles(makeStyles);
  const { t } = useI18n();
  return (
    <View style={styles.pendingRow} accessible={false}>
      <RingSpinner size={13} tone="muted" />
      <Text style={styles.pendingLabel}>{t("chat.loadingConversation")}</Text>
    </View>
  );
});

const DisplayRowItem = memo(function DisplayRowItem({
  row,
  streaming,
  onRetry,
  onOpenActivity,
}: {
  row: DisplayRow;
  streaming: boolean;
  onRetry?: (text: string) => void;
  onOpenActivity?: () => void;
}) {
  if (row.type === "activity") {
    return <ActivityRow items={row.items} streaming={streaming} />;
  }
  if (row.type === "pending") {
    return <PendingRow quiet={row.quiet} onOpenActivity={onOpenActivity} />;
  }
  if (row.type === "loading") {
    return <LoadingRow />;
  }
  if (row.type === "html") {
    return <GeneratedHtmlCard input={row.item.input} />;
  }
  return <ChatMessageItem item={row.item} onRetry={onRetry} />;
});

function AgentTranscript({
  active = true,
  floatingHeader = false,
}: {
  active?: boolean;
  floatingHeader?: boolean;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  // react-native-svg cannot resolve a dynamic token, so the halo reads the
  // resolved palette: the same values, without a second copy of the colours.
  // A shadow reads as a dark smudge on white; on a dark page it has to be a
  // white glow instead, or it simply disappears.
  const glowColor = theme.palette.chat.glow;
  const glowStops = theme.palette.chat.glowStops;
  // A little translucency lets the halo read through the button instead of
  // stopping at a hard edge.
  const buttonFill = theme.palette.chat.sendFill;
  const { tail: liveTail, head: liveHead } = useRenderTimeline();
  const liveAgentId = useSessionStore((state) => state.agentId);
  const liveCwd = useSessionStore((state) => state.cwd);
  const liveKind = useSessionStore((state) => state.kind);
  const liveBotId = useSessionStore((state) => state.botId);
  const activeConnectionId = useConnectionStore((state) => state.activeConnectionId);
  const cachedTranscript = useCachedTranscript(activeConnectionId, liveAgentId);
  const timelineLoading = useSessionStore((state) => state.timelineLoading);
  const quietProcess = useQuietProcess(activeConnectionId, liveCwd, {
    kind: liveKind,
    botId: liveBotId,
  });
  const cachedMatches =
    cachedTranscript !== null &&
    (cachedTranscript.tail.length > 0 || cachedTranscript.head.length > 0) &&
    (!liveAgentId || cachedTranscript.agentId === liveAgentId) &&
    (!activeConnectionId ||
      !cachedTranscript.connectionId ||
      cachedTranscript.connectionId === activeConnectionId) &&
    (!liveCwd ||
      cachedTranscript.cwd === liveCwd ||
      normalizeWorkspaceCwd(cachedTranscript.cwd) === normalizeWorkspaceCwd(liveCwd));
  // A switched-to session arrives in two pieces: live events from a running
  // turn land immediately, while the history read can take seconds. Stand the
  // remembered history in for whichever side is still empty, so the panel never
  // shows the current turn alone above a blank page.
  const showingCachedTail =
    cachedMatches && liveTail.length === 0 && (timelineLoading || liveHead.length === 0);
  const showingCachedHead =
    cachedMatches && liveHead.length === 0 && (timelineLoading || liveTail.length === 0);
  const showingCachedTranscript = showingCachedTail && showingCachedHead;
  const tail = showingCachedTail && cachedTranscript ? cachedTranscript.tail : liveTail;
  const head = showingCachedHead && cachedTranscript ? cachedTranscript.head : liveHead;
  // Only a fully remembered view stops being live; a remembered tail under a
  // live head is still an actively streaming turn.
  const isStreaming = useSessionStore((state) => state.isStreaming) && !showingCachedTranscript;
  const hasOlder = useSessionStore((state) => state.hasOlder);
  const loadingOlder = useSessionStore((state) => state.loadingOlder);
  const loadOlder = useSessionStore((state) => state.loadOlder);
  const listRef = useRef<FlatList<DisplayRow>>(null);
  // Inverted list: offset 0 is the newest edge. Follow new content only while
  // the reader is already there; scrolling up must not be yanked back down.
  const atNewestRef = useRef(true);
  // Scroll geometry, used by the status-bar tap to page up one screen.
  const offsetRef = useRef(0);
  const viewportHeightRef = useRef(0);
  const contentHeightRef = useRef(0);
  // Hidden scroll view that owns `scrollsToTop` so the system's status-bar tap
  // triggers our one-page scroll instead of the list jumping to offset 0.
  const statusTapRef = useRef<ScrollView>(null);
  const statusTapArmedRef = useRef(false);
  const statusTapResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Inverted list: a positive offset means the reader has scrolled away from
  // the newest message, which is when the jump-back button appears.
  const [showJump, setShowJump] = useState(false);
  useLayoutEffect(() => {
    atNewestRef.current = true;
    offsetRef.current = 0;
    contentHeightRef.current = 0;
    setShowJump(false);
  }, [liveAgentId, activeConnectionId]);
  // Kept mounted through the close so it can fade, rather than disappear at once.
  const [jumpMounted, setJumpMounted] = useState(false);
  const jumpOpacity = useRef(new Animated.Value(0)).current;
  const jumpScale = useRef(new Animated.Value(0.94)).current;

  useEffect(() => {
    if (showJump) {
      setJumpMounted(true);
      Animated.parallel([
        Animated.timing(jumpOpacity, {
          toValue: 1,
          duration: 170,
          useNativeDriver: true,
        }),
        Animated.spring(jumpScale, {
          toValue: 1,
          damping: 18,
          stiffness: 220,
          mass: 0.7,
          useNativeDriver: true,
        }),
      ]).start();
      return;
    }
    if (!jumpMounted) return;
    Animated.parallel([
      Animated.timing(jumpOpacity, {
        toValue: 0,
        duration: 150,
        useNativeDriver: true,
      }),
      Animated.timing(jumpScale, {
        toValue: 0.94,
        duration: 150,
        useNativeDriver: true,
      }),
    ]).start(({ finished }) => {
      if (finished) setJumpMounted(false);
    });
  }, [jumpMounted, jumpOpacity, jumpScale, showJump]);
  const handleScroll = useCallback(
    (event: {
      nativeEvent: {
        contentOffset: { y: number };
        contentSize: { height: number };
        layoutMeasurement: { height: number };
      };
    }) => {
      const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
      const offset = contentOffset.y;
      offsetRef.current = offset;
      viewportHeightRef.current = layoutMeasurement.height;
      contentHeightRef.current = contentSize.height;
      atNewestRef.current = offset <= 28;
      setShowJump((current) => {
        const next = offset > 72;
        return current === next ? current : next;
      });
    },
    [],
  );
  const resetStatusTapCatcher = useCallback((delay = 120) => {
    if (statusTapResetTimerRef.current) {
      clearTimeout(statusTapResetTimerRef.current);
    }
    statusTapArmedRef.current = false;
    statusTapRef.current?.scrollTo({ y: 1, animated: false });
    statusTapResetTimerRef.current = setTimeout(() => {
      statusTapArmedRef.current = true;
    }, delay);
  }, []);
  const handleStatusBarTap = useCallback(() => {
    if (!statusTapArmedRef.current) return;
    const pageHeight = viewportHeightRef.current;
    if (pageHeight <= 0) return;
    const maxOffset = Math.max(0, contentHeightRef.current - pageHeight);
    // Inverted list: increasing the offset moves toward older messages. Move a
    // little more than one viewport so the scroll reads as a full page-up.
    const target = Math.min(maxOffset, offsetRef.current + pageHeight * 1.35);
    offsetRef.current = target;
    // Leave enough room for the cancelled native animation not to fire a
    // duplicate before the next tap can arm the catcher again.
    resetStatusTapCatcher(300);
    listRef.current?.scrollToOffset({ offset: target, animated: true });
  }, [resetStatusTapCatcher]);
  const handleContentSizeChange = useCallback((_width: number, height: number) => {
    contentHeightRef.current = height;
    if (atNewestRef.current) {
      listRef.current?.scrollToOffset({ offset: 0, animated: false });
    }
  }, []);

  // Committed history is stable for the whole duration of a streamed answer;
  // only regroup the tiny active head for each visual frame. The old path
  // copied and regrouped the entire transcript for every incoming fragment.
  const committedRows = useMemo(() => groupRows(tail, quietProcess), [tail, quietProcess]);
  const activeRows = useMemo(() => groupRows(head, quietProcess), [head, quietProcess]);
  const rows = useMemo(() => {
    const list: DisplayRow[] = [
      ...activeRows.slice().reverse(),
      ...committedRows.slice().reverse(),
    ];
    // Inverted list: index 0 is the newest row. In quiet mode the process rows
    // are hidden, so "typing" stands in while the model is thinking or running
    // a tool; once answer text is arriving, that text speaks for itself.
    const lastHead = head[head.length - 1];
    const waitingForAnswer =
      quietProcess &&
      (!lastHead || lastHead.kind === "thought" || lastHead.kind === "tool_call");
    if (isStreaming && (head.length === 0 || waitingForAnswer)) {
      list.unshift({ type: "pending", key: "pending", quiet: quietProcess });
    }
    // A freshly opened session has no rows until its history lands. Blank in
    // the meantime reads as a conversation that lost its messages, and a
    // running turn's steps arriving first would otherwise look like the whole
    // conversation.
    if (timelineLoading && tail.length === 0) {
      list.push({ type: "loading", key: "loading" });
    }
    return list;
  }, [activeRows, committedRows, isStreaming, head, quietProcess, tail.length, timelineLoading]);
  const retryInterruptedTurn = useCallback((text: string) => {
    const store = useSessionStore.getState();
    if (store.isStreaming) return;
    hapticTap("light");
    // The backend re-runs the prompt already in history, so this does not add a
    // second user bubble or a duplicate message to the model's context.
    void store.retryTurn(text).catch(() => {});
  }, []);
  const [activityOpen, setActivityOpen] = useState(false);
  // The process hidden by quiet mode: the current turn's steps while it runs,
  // otherwise the newest run already committed, so the dots can still explain
  // themselves after a reload.
  const activityItems = useMemo(() => {
    const isActivity = (item: StreamItem): item is ThoughtItem | ToolCallItem =>
      item.kind === "thought" ||
      (item.kind === "tool_call" &&
        !(item.name === "show_html" && item.input !== undefined));
    const fromHead = head.filter(isActivity);
    if (fromHead.length > 0) return fromHead;
    const run: Array<ThoughtItem | ToolCallItem> = [];
    for (let index = tail.length - 1; index >= 0; index -= 1) {
      const item = tail[index]!;
      if (isActivity(item)) run.unshift(item);
      else if (run.length > 0) break;
    }
    return run;
  }, [head, tail]);
  const renderItem = useCallback(
    // The list is inverted, so index 0 is the newest row. Only that row may
    // animate: older activity in the transcript is history, not progress.
    ({ item, index }: { item: DisplayRow; index: number }) => (
      <DisplayRowItem
        row={item}
        streaming={isStreaming && index === 0}
        // Only the newest row may retry: an older interruption has newer turns
        // after it, and rerunning it out of order would rewrite the context.
        onRetry={!isStreaming && index === 0 ? retryInterruptedTurn : undefined}
        onOpenActivity={() => setActivityOpen(true)}
      />
    ),
    [isStreaming, retryInterruptedTurn],
  );

  return (
    <View style={styles.transcriptWrap}>
    {/* A transparent scroll view behind the list owns the iOS status-bar
        gesture. The chat list itself disables scrollsToTop, so tapping the
        status bar scrolls one page up instead of jumping to the first
        message. Only mounted while the chat page is the visible page. */}
    {active ? (
      <ScrollView
        ref={statusTapRef}
        style={styles.statusTapCatcher}
        scrollsToTop
        showsVerticalScrollIndicator={false}
        scrollEventThrottle={16}
        onLayout={() => resetStatusTapCatcher()}
        onScroll={(event) => {
          if (event.nativeEvent.contentOffset.y < 0.99) handleStatusBarTap();
        }}
        onScrollToTop={handleStatusBarTap}
        onContentSizeChange={() => resetStatusTapCatcher()}
      >
        <View style={styles.statusTapCatcherContent} />
      </ScrollView>
    ) : null}
    <FlatList
      ref={listRef}
      style={styles.messageList}
      data={rows}
      keyExtractor={(row) => row.key}
      renderItem={renderItem}
      extraData={isStreaming}
      onScroll={handleScroll}
      scrollsToTop={false}
      scrollEventThrottle={16}
      onContentSizeChange={handleContentSizeChange}
      onEndReached={() => {
        if (hasOlder && !loadingOlder) void loadOlder();
      }}
      onEndReachedThreshold={0.35}
      ListFooterComponent={hasOlder ? (
        <View style={styles.olderHistory}>
          <RingSpinner size={14} tone="muted" />
        </View>
      ) : null}
      contentContainerStyle={[
        styles.messageListContent,
        floatingHeader ? styles.messageListContentFloating : null,
      ]}
      initialNumToRender={18}
      maxToRenderPerBatch={12}
      updateCellsBatchingPeriod={32}
      windowSize={7}
      // Assistant bubbles grow while they stream. Native clipping keeps the
      // frame from when the cell was shorter, so the last line of a long reply
      // can be cut off even though the text is present. The list is already
      // windowed; letting the cell repaint freely is the correct trade.
      removeClippedSubviews={false}
      inverted
    />
      {jumpMounted ? (
        <Animated.View
          style={[
            styles.jumpWrap,
            { opacity: jumpOpacity, transform: [{ scale: jumpScale }] },
          ]}
          pointerEvents={showJump ? "box-none" : "none"}
        >
          {/* A radial fade reads as a diffuse glow; a shadow can only be a
              crisp drop at this size. */}
          <Svg width={110} height={110} style={styles.jumpGlow} pointerEvents="none">
            <Defs>
              <RadialGradient id="jumpGlow" cx="50%" cy="50%" r="50%">
                <Stop offset="0" stopColor={glowColor} stopOpacity={glowStops[0]} />
                <Stop offset="0.3" stopColor={glowColor} stopOpacity={glowStops[1]} />
                <Stop offset="0.62" stopColor={glowColor} stopOpacity={glowStops[2]} />
                <Stop offset="1" stopColor={glowColor} stopOpacity={0} />
              </RadialGradient>
            </Defs>
            <Circle cx={55} cy={55} r={55} fill="url(#jumpGlow)" />
          </Svg>
          <PressableRow
            style={[styles.jumpButton, { backgroundColor: buttonFill }]}
            haptic="light"
            scale={false}
            onPress={() => {
              hapticTap("light");
              listRef.current?.scrollToOffset({ offset: 0, animated: true });
              setShowJump(false);
            }}
            accessibilityRole="button"
            accessibilityLabel={t("chat.jumpToLatest")}
          >
            <Icon name="chevron-down" size={17} strokeWidth={2.2} color={theme.colors.textSecondary} />
          </PressableRow>
        </Animated.View>
      ) : null}
      <ActivitySheet
        visible={activityOpen && quietProcess && activityItems.length > 0}
        items={activityItems}
        onClose={() => setActivityOpen(false)}
      />
    </View>
  );
}

/**
 * A permission request or a question the agent is waiting on. It used to be
 * auto-approved, which meant the reader never saw anything.
 */
const PendingPermissionCard = memo(function PendingPermissionCard() {
  const styles = useThemedStyles(makeStyles);
  const { t } = useI18n();
  const { height: windowHeight } = useWindowDimensions();
  const request = useSessionStore((state) => state.pendingPermission);
  const respond = useSessionStore((state) => state.respondToPermission);
  const [answer, setAnswer] = useState("");
  // A question's options are easy to hit by accident, so a tap only selects one
  // and the explicit confirm sends it. Permission prompts stay one tap.
  const [selectedAction, setSelectedAction] = useState<number | null>(null);
  // Structured multi-question forms (Paseo) keep one draft per question.
  const [questionDrafts, setQuestionDrafts] = useState<
    Array<{ selected: number[]; text: string }>
  >([]);
  useEffect(() => {
    setAnswer("");
    setSelectedAction(null);
    setQuestionDrafts((request?.questions ?? []).map(() => ({ selected: [], text: "" })));
  }, [request?.id]);
  if (!request) return null;

  const isQuestion = request.kind === "question";
  const title =
    request.title ||
    request.name ||
    (isQuestion ? t("chat.questionTitle") : t("chat.permissionTitle"));
  const actions = request.actions?.length
    ? request.actions
    : [{ id: "", label: t("chat.permissionDeny"), behavior: "deny" as const }];
  const questions = request.questions ?? [];
  const structured = questions.length > 0;
  const draftFor = (index: number) =>
    questionDrafts[index] ?? { selected: [] as number[], text: "" };
  const updateDraft = (index: number, patch: Partial<{ selected: number[]; text: string }>) => {
    setQuestionDrafts((previous) => {
      const next = questions.map((_, questionIndex) => (
        previous[questionIndex] ?? { selected: [] as number[], text: "" }
      ));
      next[index] = { ...next[index]!, ...patch };
      return next;
    });
  };
  const allowsText = (question: (typeof questions)[number]) =>
    !question.options?.length || question.allowOther === true;
  const questionAnswered = (
    question: (typeof questions)[number],
    draft: { selected: number[]; text: string },
  ) => {
    if (allowsText(question) && draft.text.trim()) return true;
    if (draft.selected.length > 0) return true;
    return question.allowEmpty === true;
  };
  const structuredReady =
    structured && questions.every((question, index) => questionAnswered(question, draftFor(index)));
  const buildQuestionAnswers = () => {
    const answers: Record<string, string | string[]> = {};
    questions.forEach((question, index) => {
      const draft = draftFor(index);
      const text = draft.text.trim();
      const labels = draft.selected
        .map((optionIndex) => question.options?.[optionIndex]?.label)
        .filter((label): label is string => Boolean(label));
      const allowText = allowsText(question);
      const key = question.key || question.header || `Question ${index + 1}`;
      if (question.multiSelect) {
        const values = [...labels, ...(allowText && text ? [text] : [])];
        if (values.length > 0) answers[key] = values;
        else if (question.allowEmpty) answers[key] = [];
      } else {
        const value = allowText && text ? text : labels[0];
        if (value !== undefined) answers[key] = value;
        else if (question.allowEmpty) answers[key] = "";
      }
    });
    return answers;
  };
  const dismissQuestion = () => {
    hapticTap("selection");
    const deny = request.actions?.find((action) => action.behavior === "deny");
    void respond(deny?.id || null);
  };

  return (
    <View style={styles.permissionCard}>
      <Text style={styles.permissionTitle} numberOfLines={3}>
        {title}
      </Text>
      <ScrollView
        style={{ maxHeight: Math.max(160, Math.min(windowHeight * 0.45, 420)) }}
        contentContainerStyle={styles.permissionBody}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator
      >
      {request.description ? (
        <Text style={styles.permissionText}>{request.description}</Text>
      ) : null}
      {structured ? (
        <View style={styles.permissionQuestions}>
          {questions.map((question, index) => {
            const draft = draftFor(index);
            const options = question.options ?? [];
            const allowText = allowsText(question);
            return (
              <View key={question.key || index} style={styles.permissionQuestion}>
                {question.header ? (
                  <Text style={styles.permissionQuestionHeader}>{question.header}</Text>
                ) : null}
                {question.question && question.question !== question.header ? (
                  <Text style={styles.permissionText}>{question.question}</Text>
                ) : null}
                {options.length > 0 ? (
                  <View style={styles.permissionOptions}>
                    {options.map((option, optionIndex) => {
                      const selected = draft.selected.includes(optionIndex);
                      return (
                        <TouchableOpacity
                          key={option.label + optionIndex}
                          style={[
                            styles.permissionOption,
                            selected && styles.permissionActionSelected,
                          ]}
                          activeOpacity={0.7}
                          accessibilityRole="button"
                          accessibilityState={{ selected }}
                          onPress={() => {
                            hapticTap("selection");
                            if (question.multiSelect) {
                              updateDraft(index, {
                                selected: selected
                                  ? draft.selected.filter((value) => value !== optionIndex)
                                  : [...draft.selected, optionIndex],
                              });
                              return;
                            }
                            updateDraft(index, { selected: [optionIndex], text: "" });
                          }}
                        >
                          <Text
                            style={[
                              styles.permissionOptionText,
                              selected && styles.permissionActionTextSelected,
                            ]}
                          >
                            {option.label}
                          </Text>
                          {option.description ? (
                            <Text
                              style={[
                                styles.permissionOptionDescription,
                                selected && styles.permissionOptionDescriptionSelected,
                              ]}
                            >
                              {option.description}
                            </Text>
                          ) : null}
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                ) : null}
                {allowText ? (
                  <TextInput
                    style={styles.permissionInput}
                    value={draft.text}
                    onChangeText={(text) => {
                      updateDraft(index, {
                        text,
                        ...(question.multiSelect || !text ? {} : { selected: [] }),
                      });
                    }}
                    placeholder={question.placeholder ?? t("chat.permissionAnswerPlaceholder")}
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                ) : null}
              </View>
            );
          })}
        </View>
      ) : request.input ? (
        <View style={styles.permissionInputRow}>
          <TextInput
            style={styles.permissionInput}
            value={answer}
            onChangeText={(text) => {
              setAnswer(text);
              // Typing is the reader's current answer; drop an option pick.
              if (isQuestion && text) setSelectedAction(null);
            }}
            placeholder={t("chat.permissionAnswerPlaceholder")}
            keyboardType={request.input.kind === "number" ? "numbers-and-punctuation" : "default"}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="send"
            onSubmitEditing={() => {
              const value = answer.trim();
              if (!value) return;
              hapticTap("selection");
              void respond(null, value);
            }}
          />
          {!isQuestion ? (
            <TouchableOpacity
              style={[styles.permissionAction, !answer.trim() && styles.permissionActionDisabled]}
              activeOpacity={0.7}
              disabled={!answer.trim()}
              accessibilityRole="button"
              onPress={() => {
                hapticTap("selection");
                void respond(null, answer.trim());
              }}
            >
              <Text style={styles.permissionActionText}>{t("chat.send")}</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      ) : null}
      </ScrollView>
      {structured ? (
        <View style={styles.permissionActions}>
          <TouchableOpacity
            style={[styles.permissionAction, styles.permissionActionDeny]}
            activeOpacity={0.7}
            accessibilityRole="button"
            onPress={dismissQuestion}
          >
            <Text style={[styles.permissionActionText, styles.permissionActionTextDeny]}>
              {request.actions?.find((action) => action.behavior === "deny")?.label ||
                t("chat.permissionDeny")}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[
              styles.permissionAction,
              styles.permissionConfirm,
              !structuredReady && styles.permissionActionDisabled,
            ]}
            activeOpacity={0.7}
            disabled={!structuredReady}
            accessibilityRole="button"
            accessibilityState={{ disabled: !structuredReady }}
            onPress={() => {
              if (!structuredReady) return;
              hapticTap("selection");
              void respond(null, undefined, buildQuestionAnswers());
            }}
          >
            <Text style={[styles.permissionActionText, styles.permissionConfirmText]}>
              {t("chat.questionConfirm")}
            </Text>
          </TouchableOpacity>
        </View>
      ) : (
        <View style={styles.permissionActions}>
          {actions.map((action, index) => {
            const deny = action.behavior === "deny";
            const selected = isQuestion && selectedAction === index;
            return (
              <TouchableOpacity
                key={action.id || "deny"}
                style={[
                  styles.permissionAction,
                  deny && styles.permissionActionDeny,
                  selected && styles.permissionActionSelected,
                ]}
                activeOpacity={0.7}
                accessibilityRole="button"
                accessibilityState={isQuestion ? { selected } : undefined}
                onPress={() => {
                  hapticTap("selection");
                  if (isQuestion) {
                    setSelectedAction(index);
                    // Picking an option replaces whatever was typed.
                    setAnswer("");
                    return;
                  }
                  void respond(action.id || null);
                }}
              >
                <Text
                  style={[
                    styles.permissionActionText,
                    deny && styles.permissionActionTextDeny,
                    selected && styles.permissionActionTextSelected,
                  ]}
                  numberOfLines={1}
                >
                  {action.label || (deny ? t("chat.permissionDeny") : t("chat.permissionAllow"))}
                </Text>
              </TouchableOpacity>
            );
          })}
          {isQuestion ? (
            (() => {
              const typed = answer.trim();
              const ready = Boolean(typed) || selectedAction !== null;
              return (
                <TouchableOpacity
                  style={[
                    styles.permissionAction,
                    styles.permissionConfirm,
                    !ready && styles.permissionActionDisabled,
                  ]}
                  activeOpacity={0.7}
                  disabled={!ready}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: !ready }}
                  onPress={() => {
                    if (!ready) return;
                    hapticTap("selection");
                    if (typed) {
                      void respond(null, typed);
                      return;
                    }
                    if (selectedAction === null) return;
                    void respond(actions[selectedAction]?.id || null);
                  }}
                >
                  <Text style={[styles.permissionActionText, styles.permissionConfirmText]}>
                    {t("chat.questionConfirm")}
                  </Text>
                </TouchableOpacity>
              );
            })()
          ) : null}
        </View>
      )}
    </View>
  );
});

function effortLabel(effort: string): string {
  // "xhigh" reads as a level, not a word.
  const spaced = effort === "xhigh" ? "x-high" : effort;
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function ThinkingChip({
  label,
  active,
  onPress,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  return (
    <TouchableOpacity
      style={[styles.thinkingChip, active && styles.thinkingChipActive]}
      activeOpacity={0.7}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
    >
      <Text style={[styles.thinkingChipText, active && styles.thinkingChipTextActive]}>
        {label}
      </Text>
    </TouchableOpacity>
  );
}

interface CatalogSession {
  connectionId: string;
  agent: BackendAgentEntry["agent"];
}

function activeSessionTitle(
  sources: BackendCatalogEntry[],
  connectionId: string | null,
  activeId: string | null,
): string {
  if (!connectionId || !activeId) return translate("chat.newSessionTitle");
  const match = sources
    .find((source) => source.connectionId === connectionId)
    ?.sessions.find((entry) => entry.agent.id === activeId && !entry.agent.archivedAt);
  return match?.agent.title?.trim() || translate("chat.newSessionTitle");
}


export const AgentChatPanel = memo(function AgentChatPanel({
  showInput = true,
  avoidKeyboard = true,
  showHeader = true,
  active = true,
  onRequestClose,
  switcherControl,
  onSessionListChange,
  containerStyle,
}: {
  /** Extra root style, e.g. the mobile shell paints the card surface white. */
  containerStyle?: StyleProp<ViewStyle>;
  /** Whether this panel is the visible page (mobile pager keeps both mounted). */
  active?: boolean;
  // On mobile the chat input is hoisted into the shared floating dock, so the
  // panel renders just the header + message list. Desktop keeps its own input.
  showInput?: boolean;
  // Whether to wrap in KeyboardAvoidingView. Off on mobile, where the dock (and
  // the root KeyboardAvoidingView) already handle keyboard avoidance.
  avoidKeyboard?: boolean;
  // Desktop renders the full title/status/model header. Mobile keeps model
  // selection inside the compact session picker opened from its title bar.
  showHeader?: boolean;
  // The session list floats inside this panel, so a page-level dock (the shared
  // composer) sits outside its bounds; this lets the host close the panel when
  // the document page comes back.
  switcherControl?: { current: (() => void) | null };
  /** Reports whether the session list page is showing, and the active title. */
  onSessionListChange?: (open: boolean, title: string) => void;
  // Mobile's agent pane passes its pane toggle here. It enables the compact
  // header and the header's right-side agent button, which switches back to the
  // document pane. Desktop keeps the full title/status/model header.
  onRequestClose?: () => void;
} = {}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  // Full-page panels hang directly under whichever header is on screen: the
  // desktop header is 48, the mobile header matches the Files title bar at 52.
  const inlinePanelTop = showHeader ? 48 : 52;
  const localApiReady = useLocalApiReady();
  // The unread mark sits on top of a session glyph, so it needs the same ring
  // the workspace icon uses to separate the dot from whatever it covers.
  const dotRing = useTheme().palette.statusDotRing;
  const opening = useWriterOpeningStore((state) => state.opening);
  const openingConnectionId = useWriterOpeningStore((state) => state.target?.connectionId ?? null);
  const agentId = useSessionStore((state) => state.agentId);
  const hasLiveTranscript = useSessionStore(
    (state) => state.tail.length > 0 || state.head.length > 0,
  );
  // Keep the catalog live even when this panel has no active agent: other
  // workspaces' running/finished states must keep updating in the background.
  const { entries, loading: sessionsLoading } = useBackendCatalog({ enabled: true });
  const isStreaming = useSessionStore((state) => state.isStreaming);
  const agentStatus = useSessionStore((state) => state.agentStatus);
  // Cross-session status: the catalog keeps this current in the background.
  // Running sessions swap the row glyph for a spinner; a finished one leaves a
  // dot on that row until the session is opened.
  const runningSessions = useAgentActivityStore((state) => state.running);
  const completedSessions = useAgentActivityStore((state) => state.completedAt);
  const cwd = useSessionStore((state) => state.cwd);
  const activeKind = useSessionStore((state) => state.kind);
  const activeBotId = useSessionStore((state) => state.botId);
  const workspaceId = useSessionStore((state) => state.workspaceId);
  const provider = useSessionStore((state) => state.provider);
  const model = useSessionStore((state) => state.model);
  const providerModels = useProvidersStore((state) => state.entries);
  const modelReasoning = usePreferencesStore((state) => state.modelReasoning);
  const setModelReasoning = usePreferencesStore((state) => state.setModelReasoning);
  const client = useConnectionStore((state) => state.client);
  const connections = useConnectionStore((state) => state.connections);
  const activeConnectionId = useConnectionStore((state) => state.activeConnectionId);
  const savedConnections = useConnectionStore((state) => state.savedConnections);
  const [providerOpen, setProviderOpen] = useState(false);
  const availableProviders = providerModels.filter((entry) => entry.available);
  // The row always reports which endpoint serves the session; only a local
  // connection with several providers makes it a switcher.
  const canSwitchProvider = client?.kind === "local" && availableProviders.length > 1;
  const localNeedsSetup = client?.kind === "local" && !localApiReady;
  const currentProviderEntry = providerModels.find((entry) => entry.provider === provider);
  const activeSavedLocal = savedConnections.find(
    (entry) => entry.id === activeConnectionId && entry.mode === "local",
  );
  const rawProviderLabel =
    localProviderLabelForId(provider, activeSavedLocal?.localProviders) ??
    currentProviderEntry?.label ??
    provider ??
    t("model.providerFallback");
  const currentProviderLabel =
    rawProviderLabel === "Built-in"
      ? t("connection.builtIn")
      : rawProviderLabel === "Custom"
        ? t("connection.apiPresetCustom")
        : rawProviderLabel;

  // A restored session can open before the provider catalog was fetched
  // (including a Paseo session after switching connections). Load it so the
  // details panel and new-session picker already have models to show.
  useEffect(() => {
    if (!client) return;
    void useProvidersStore.getState().loadProviders({ cwd: cwd ?? undefined });
  }, [client, cwd]);
  const quietProcess = useQuietProcess(activeConnectionId, cwd, {
    kind: activeKind,
    botId: activeBotId,
  });
  const isSwitchingConnection = useConnectionStore((state) => state.isSwitchingConnection);
  const connectingConnectionIds = useConnectionStore((state) => state.connectingConnectionIds);
  const connectionState = useActiveConnectionState();
  const cachedTranscript = useCachedTranscript(activeConnectionId, agentId);
  const showingCachedTranscript =
    !hasLiveTranscript &&
    cachedTranscript !== null &&
    (cachedTranscript.tail.length > 0 || cachedTranscript.head.length > 0) &&
    (!agentId || cachedTranscript.agentId === agentId) &&
    (!activeConnectionId ||
      !cachedTranscript.connectionId ||
      cachedTranscript.connectionId === activeConnectionId) &&
    (!cwd || cachedTranscript.cwd === cwd);

  // The session on screen is already being watched: a turn that ends there is
  // not an unread "Done" item. Keep the activity store pointed at it so a
  // completion update arriving later still skips the unread mark.
  useEffect(() => {
    const activity = useAgentActivityStore.getState();
    if (!activeConnectionId || !agentId) {
      activity.setViewedSession(null, null);
      return;
    }
    activity.setViewedSession(activeConnectionId, agentId);
    return () => {
      const current = useAgentActivityStore.getState();
      if (current.viewedKey === agentActivityKey(activeConnectionId, agentId)) {
        current.setViewedSession(null, null);
      }
    };
  }, [agentId, activeConnectionId]);

  const [switcherOpen, setSwitcherOpen] = useState(false);
  // Opening the list should show the current backend state, not whatever was
  // last cached between slow background polls.
  useEffect(() => {
    if (!switcherOpen) return;
    void useBackendCatalogStore
      .getState()
      .refresh(activeConnectionId ?? undefined, { workspaces: false });
  }, [switcherOpen, activeConnectionId]);
  // The header title opens this session's own details, mirroring the document
  // page where the title opens the outline.
  const [infoOpen, setInfoOpen] = useState(false);
  // Same slide/fade as the document outline dropdown, both directions.
  const [infoMounted, setInfoMounted] = useState(infoOpen);
  const infoProgress = useRef(new Animated.Value(infoOpen ? 1 : 0)).current;
  useEffect(() => {
    const useNativeDriver = Platform.OS !== "web";
    if (infoOpen) {
      setInfoMounted(true);
      Animated.timing(infoProgress, {
        toValue: 1,
        duration: 170,
        easing: Easing.out(Easing.cubic),
        useNativeDriver,
      }).start();
      return;
    }
    Animated.timing(infoProgress, {
      toValue: 0,
      duration: 130,
      easing: Easing.in(Easing.cubic),
      useNativeDriver,
    }).start(({ finished }) => {
      if (finished) setInfoMounted(false);
    });
  }, [infoOpen, infoProgress]);
  const [switcherBusy, setSwitcherBusy] = useState(false);
  const [switcherError, setSwitcherError] = useState<string | null>(null);
  const [renameTarget, setRenameTarget] = useState<CatalogSession | null>(null);
  const [newSessionPickerOpen, setNewSessionPickerOpen] = useState(false);
  const [newSessionBusy, setNewSessionBusy] = useState(false);
  const [newSessionError, setNewSessionError] = useState<string | null>(null);

  useEffect(() => {
    if (!switcherControl) return;
    switcherControl.current = () => {
      setSwitcherOpen(false);
      setInfoOpen(false);
    };
    return () => {
      switcherControl.current = null;
    };
  }, [switcherControl]);

  const operationInFlight = useRef(false);
  const operationGeneration = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      operationGeneration.current += 1;
    };
  }, []);

  useEffect(() => {
    operationGeneration.current += 1;
    operationInFlight.current = false;
    setSwitcherBusy(false);
    setSwitcherError(null);
    setNewSessionBusy(false);
    setNewSessionError(null);
    setNewSessionPickerOpen(false);
  }, [client, activeConnectionId, cwd]);

  async function chooseProvider(nextProvider: string) {
    setProviderOpen(false);
    const entry = availableProviders.find((candidate) => candidate.provider === nextProvider);
    if (!entry) return;
    const preferences = usePreferencesStore.getState();
    const nextModel =
      entry.models.find((candidate) => candidate.id === preferences.lastModel)?.id ??
      entry.models.find((candidate) => candidate.isDefault)?.id ??
      entry.models[0]?.id ??
      null;
    try {
      await useSessionStore.getState().setRouting(nextProvider, nextModel);
      preferences.setLastProvider(nextProvider);
      preferences.setLastModel(nextModel);
      const current = useSessionStore.getState();
      const scopeKey = composerScopeKeyFor({
        connectionId: activeConnectionId,
        cwd: current.cwd,
        workspaceId: current.workspaceId,
        kind: current.kind,
        botId: current.botId,
      });
      if (scopeKey) {
        useComposerScopeStore.getState().setModel(scopeKey, {
          provider: nextProvider,
          model: nextModel,
        });
      }
      hapticTap("selection");
    } catch (error) {
      showToast(error instanceof Error ? error.message : t("model.failed"));
    }
  }

  async function deleteSession(item: CatalogSession) {
    const wasActive = item.connectionId === activeConnectionId && item.agent.id === agentId;
    // The switcher lists sessions by recency. Remember the neighbour on either
    // side before the archived row disappears, so an active session lands on
    // the nearest remaining conversation instead of an empty panel.
    const source = useBackendCatalogStore
      .getState()
      .entries.find((entry) => entry.connectionId === item.connectionId);
    const siblings = (source?.sessions ?? []).filter(
      ({ agent }) =>
        !agent.archivedAt &&
        (item.agent.kind === "personal"
          ? agent.kind === "personal" &&
            (!item.agent.agentId || agent.agentId === item.agent.agentId)
          : agent.kind !== "personal" &&
            normalizeWorkspaceCwd(agent.cwd) === normalizeWorkspaceCwd(item.agent.cwd)),
    );
    const index = siblings.findIndex(({ agent }) => agent.id === item.agent.id);
    const replacement = index >= 0 ? siblings[index + 1] ?? siblings[index - 1] ?? null : null;

    const target =
      connections.find((entry) => entry.id === item.connectionId)?.client ??
      useConnectionStore.getState().client;
    if (!target) return;

    setSwitcherBusy(true);
    setSwitcherError(null);
    try {
      await target.archiveAgent(item.agent.id);
      useAgentActivityStore.getState().markSeen(item.connectionId, [item.agent.id]);
      await useBackendCatalogStore
        .getState()
        .refresh(item.connectionId, { workspaces: false });

      if (wasActive) {
        if (replacement) {
          await switchToSession({ connectionId: item.connectionId, agent: replacement.agent });
        } else {
          // Last session in this workspace: reopen the directory, which restores
          // another candidate or creates a fresh conversation.
          await useWriterOpeningStore.getState().open({
            connectionId: item.connectionId,
            cwd: item.agent.cwd,
            workspaceId: item.agent.workspaceId ?? null,
          });
          if (mounted.current) setSwitcherOpen(false);
        }
      }
    } catch (error) {
      setSwitcherError(error instanceof Error ? error.message : t("chat.couldNotDelete"));
    } finally {
      if (mounted.current) setSwitcherBusy(false);
    }
  }

  function confirmDelete(item: CatalogSession) {
    const title = item.agent.title?.trim() || t("chat.newSessionTitle");
    const active = item.connectionId === activeConnectionId && item.agent.id === agentId;
    Alert.alert(
      t("chat.archiveTitle"),
      active
        ? t("chat.archiveActiveBody", { title })
        : t("chat.archiveBody", { title }),
      [
        { text: t("common.cancel"), style: "cancel" },
        { text: t("chat.archive"), style: "destructive", onPress: () => void deleteSession(item) },
      ],
    );
  }

  async function renameSession(item: CatalogSession, value: string) {
    const title = value.trim();
    setRenameTarget(null);
    if (!title) return;
    const target = connections.find((entry) => entry.id === item.connectionId)?.client;
    if (!target || !target.renameAgent) {
      setSwitcherError(t("chat.renameUnsupported"));
      return;
    }
    setSwitcherBusy(true);
    setSwitcherError(null);
    try {
      await target.renameAgent(item.agent.id, title);
      await useBackendCatalogStore
        .getState()
        .refresh(item.connectionId, { workspaces: false });
    } catch (error) {
      setSwitcherError(error instanceof Error ? error.message : t("chat.couldNotRename"));
    } finally {
      if (mounted.current) setSwitcherBusy(false);
    }
  }

  // Bots are one persistent conversation each: no session list or new chat.
  const isPersonal = activeKind === "personal";
  useEffect(() => {
    if (isPersonal) setSwitcherOpen(false);
  }, [isPersonal]);
  const [activeBotAvatar, setActiveBotAvatar] = useState<string | null>(null);
  const [activeBotName, setActiveBotName] = useState<string | null>(null);
  const [activeBotCount, setActiveBotCount] = useState(0);
  const [botEditBusy, setBotEditBusy] = useState(false);
  useEffect(() => {
    if (!isPersonal || !activeBotId || !client?.listBots) {
      setActiveBotAvatar(null);
      setActiveBotName(null);
      setActiveBotCount(0);
      return;
    }
    let cancelled = false;
    void client
      .listBots()
      .then((bots) => {
        if (cancelled) return;
        const bot = bots.find((entry) => entry.id === activeBotId);
        setActiveBotAvatar(bot ? bot.avatar ?? "robot" : null);
        setActiveBotName(bot?.name ?? null);
        setActiveBotCount(bots.length);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isPersonal, activeBotId, client, entries]);
  const sessionSources = useMemo(
    () => entries.flatMap((source) => {
      if (source.connectionId !== activeConnectionId || !cwd) return [];
      const connection = connections.find((item) => item.id === source.connectionId);
      if (!connection) return [];
      const personal = activeKind === "personal";
      return [{
        key: source.connectionId,
        source,
        data: source.sessions
          .filter(({ agent }) => !agent.archivedAt && (
            personal
              ? agent.kind === "personal" &&
                (!activeBotId || agent.agentId === activeBotId)
              : agent.kind !== "personal" && normalizeWorkspaceCwd(agent.cwd) === normalizeWorkspaceCwd(cwd)
          ))
          .map(({ agent }): CatalogSession => ({ connectionId: source.connectionId, agent })),
      }];
    }),
    [entries, connections, activeConnectionId, activeKind, activeBotId, cwd],
  );

  // The session sheet names the connection it belongs to. The same banner the
  // workspace sidebar uses carries that name, its address, and the connection's
  // state, so a reconnect reads identically in both lists.
  const activeSource = entries.find((entry) => entry.connectionId === activeConnectionId) ?? null;
  const activeLive = connections.find((entry) => entry.id === activeConnectionId) ?? null;
  const activeSaved = savedConnections.find((entry) => entry.id === activeConnectionId) ?? null;
  const connectionErrored =
    connectionState.status === "disposed" ||
    (connectionState.status === "disconnected" && Boolean(connectionState.reason));
  const foregroundBusy =
    activeConnectionId != null &&
    (connectingConnectionIds.includes(activeConnectionId) ||
      (opening && openingConnectionId === activeConnectionId));
  const sessionsError = activeSource?.sessionsError ?? null;
  // The transport can stay connected while the session list request fails.
  // That is a listing error, not a connection state, so it gets its own
  // error presentation instead of a green "Connected" beside a retry.
  const sessionsFailed =
    Boolean(activeConnectionId) &&
    !foregroundBusy &&
    connectionState.status === "connected" &&
    Boolean(sessionsError);
  const connectionBannerStatus: ConnectionBannerStatus =
    !activeConnectionId
      ? "offline"
      : foregroundBusy && !connectionErrored
        ? "connecting"
        : sessionsFailed
          ? "error"
          : connectionState.status === "connected"
            ? "connected"
            : !activeLive
              ? "offline"
              : connectionErrored
                ? "error"
                : "connecting";
  const rawConnectionLabel =
    activeSource?.label ?? activeLive?.label ?? activeSaved?.label ?? "";
  const [rawConnectionName, ...rawConnectionRest] = rawConnectionLabel.split(" · ");
  const connectionEndpointHost = (activeSource?.endpoint ?? activeLive?.endpoint ?? "")
    .replace(/^local:\/\//, "")
    .split("/")[0];
  const connectionBannerLabel =
    activeSaved?.alias?.trim() || rawConnectionName || t("workspace.connection");
  const connectionBannerDetail =
    rawConnectionRest.join(" · ") ||
    (connectionEndpointHost && connectionEndpointHost !== "harness"
      ? connectionEndpointHost
      : null);
  const connectionBannerMessage = sessionsFailed
    ? sessionsError
    : connectionState.status === "disconnected"
      ? connectionState.reason ?? null
      : null;
  const showConnectionBanner =
    Boolean(activeConnectionId) &&
    (connectionBannerStatus !== "connected" || Boolean(connectionBannerMessage));

  const reasoningMeta = useMemo(
    () =>
      providerModels
        .find((entry) => entry.provider === provider)
        ?.models.find((candidate) => candidate.id === model)?.reasoning,
    [model, provider, providerModels],
  );
  const reasoningEfforts = reasoningMeta?.efforts ?? [];
  const reasoningChoice = (model ? modelReasoning[model] : undefined) ?? { enabled: false };

  const currentSession: CatalogSession | null = useMemo(() => {
    if (!activeConnectionId || !agentId) return null;
    const source = entries.find((entry) => entry.connectionId === activeConnectionId);
    const found = source?.sessions.find(
      ({ agent }) => agent.id === agentId && !agent.archivedAt,
    );
    return found ? { connectionId: activeConnectionId, agent: found.agent } : null;
  }, [activeConnectionId, agentId, entries]);

  const renameSupported = Boolean(
    connections.find((entry) => entry.id === activeConnectionId)?.client?.renameAgent,
  );

  // The session entry in the header mirrors the rows in its list: a finished
  // turn the reader has not opened leaves the same green dot on the icon.
  const hasUnreadSession = sessionSources.some((section) =>
    section.data.some(({ connectionId, agent }) => {
      if (connectionId === activeConnectionId && agent.id === agentId) return false;
      const key = agentActivityKey(connectionId, agent.id);
      return !runningSessions[key] && Boolean(completedSessions[key]);
    }));

  const liveSessionTitle = activeSessionTitle(entries, activeConnectionId, agentId);
  const newSessionTitle = t("chat.newSessionTitle");
  const cachedTitle = cachedTranscript && cachedTranscript.agentId === agentId
    ? cachedTranscript.title
    : null;
  const sessionTitle = liveSessionTitle !== newSessionTitle
    ? liveSessionTitle
    : (isPersonal ? activeBotName ?? cachedTitle : cachedTitle)
      ?? liveSessionTitle;

  useEffect(() => {
    onSessionListChange?.(isPersonal ? false : switcherOpen, sessionTitle);
  }, [isPersonal, onSessionListChange, sessionTitle, switcherOpen]);

  async function switchToSession({ connectionId, agent }: CatalogSession) {
    const connection = useConnectionStore.getState();
    if (operationInFlight.current || useWriterOpeningStore.getState().opening || connection.isSwitchingConnection) return;
    if (connectionId === connection.activeConnectionId && agent.id === useSessionStore.getState().agentId) {
      // Tapping the open session is the way back to the conversation.
      setSwitcherOpen(false);
      return;
    }
    operationInFlight.current = true;
    setSwitcherBusy(true);
    setSwitcherError(null);
    // Leave the list as soon as the row is tapped. Waiting for the metadata
    // read before dismissing made the tap feel unresponsive, even though the
    // switch itself usually lands in well under a second.
    setSwitcherOpen(false);
    try {
      const opened = await useWriterOpeningStore.getState().open({
        connectionId, agentId: agent.id, cwd: agent.cwd, workspaceId: agent.workspaceId ?? null,
      });
      if (!mounted.current) return;
      if (opened) {
        // Opening the session is what clears its "finished while away" mark.
        useAgentActivityStore.getState().markSeen(connectionId, [agent.id]);
      } else {
        // A superseded tap hands the screen to the newer session; only a real
        // failure brings the list back, with the reason attached.
        const message = useWriterOpeningStore.getState().error;
        if (message) {
          setSwitcherError(message);
          setSwitcherOpen(true);
        }
      }
    } finally {
      operationInFlight.current = false;
      if (mounted.current) setSwitcherBusy(false);
    }
  }

  async function startNewSession(selection: ProviderModelSelection) {
    if (isPersonal) return;
    if (operationInFlight.current || useWriterOpeningStore.getState().opening || !cwd || !client || !activeConnectionId) return;
    const connection = useConnectionStore.getState();
    if (connection.isSwitchingConnection || connection.activeConnectionId !== activeConnectionId ||
      connection.client !== client) return;
    if (selectActiveConnectionState(connection).status !== "connected") {
      setNewSessionError("This backend is reconnecting. Try again in a moment.");
      return;
    }
    operationInFlight.current = true;
    const generation = ++operationGeneration.current;
    const isCurrent = () => mounted.current && generation === operationGeneration.current &&
      useConnectionStore.getState().activeConnectionId === activeConnectionId &&
      useConnectionStore.getState().client === client;
    setNewSessionError(null);
    setNewSessionBusy(true);
    try {
      const currentSession = useSessionStore.getState();
      const creation = currentSession.createAgent(selection.provider, cwd, {
        model: selection.model ?? undefined,
        mode: selection.mode,
        workspaceId: workspaceId ?? undefined,
        ...(currentSession.kind === "personal"
          ? {
              kind: "personal" as const,
              ...(currentSession.botId ? { botId: currentSession.botId } : {}),
            }
          : {}),
      });
      const restoreGeneration = useSessionStore.getState()._restoreGeneration;
      await creation;
      if (!isCurrent() || useSessionStore.getState()._restoreGeneration !== restoreGeneration) return;
      usePreferencesStore.getState().setLastProvider(selection.provider);
      usePreferencesStore.getState().setLastModel(selection.model);
      const scopeKey = composerScopeKeyFor({
        connectionId: activeConnectionId,
        cwd,
        workspaceId: currentSession.workspaceId,
        kind: currentSession.kind,
        botId: currentSession.botId,
      });
      if (scopeKey) {
        useComposerScopeStore.getState().setModel(scopeKey, {
          provider: selection.provider,
          model: selection.model,
        });
      }
      if (selection.model && selection.reasoning) {
        usePreferencesStore.getState().setModelReasoning(selection.model, selection.reasoning);
      }
      setNewSessionPickerOpen(false);
      // Creation switches to the new session; leave the list for it.
      setSwitcherOpen(false);
      void useBackendCatalogStore.getState().refresh(activeConnectionId, { workspaces: false });
    } catch (err) {
      if (!isCurrent() || isSessionRestoreSuperseded(err)) return;
      setNewSessionError(
        err instanceof Error ? err.message : "Failed to create session",
      );
    } finally {
      if (generation === operationGeneration.current) {
        operationInFlight.current = false;
        if (mounted.current) setNewSessionBusy(false);
      }
    }
  }


  function reconnectActiveConnection() {
    if (!activeConnectionId) return;
    void useConnectionStore
      .getState()
      .connectSaved(activeConnectionId)
      .catch((error) => {
        showToast(error instanceof Error ? error.message : t("connection.couldNotConnect"));
      });
  }

  function retryActiveSessions() {
    if (!activeConnectionId) return;
    void useBackendCatalogStore
      .getState()
      .refresh(activeConnectionId, { workspaces: false });
  }

  async function saveActiveBot(rawName: string, avatar: BotAvatarId) {
    const name = rawName.trim();
    if (!name || !activeBotId || botEditBusy) return;
    if (!client?.listBots || !client.updateBot) {
      showToast(t("bot.updateFailed"));
      return;
    }
    setBotEditBusy(true);
    try {
      const bots = await client.listBots();
      if (
        bots.some(
          (bot) =>
            bot.id !== activeBotId &&
            bot.name.trim().toLowerCase() === name.toLowerCase(),
        )
      ) {
        showToast(t("bot.nameExists", { name }));
        return;
      }
      const updated = await client.updateBot(activeBotId, { name, avatar });
      setActiveBotName(updated.name);
      setActiveBotAvatar(updated.avatar ?? "robot");
      setActiveBotCount((count) => Math.max(count, bots.length));
      if (activeConnectionId) {
        void useBackendCatalogStore
          .getState()
          .refresh(activeConnectionId, { workspaces: false });
      }
      setInfoOpen(false);
    } catch (error) {
      showToast(error instanceof Error ? error.message : t("bot.updateFailed"));
    } finally {
      setBotEditBusy(false);
    }
  }

  function confirmArchiveActiveBot() {
    if (!activeBotId || botEditBusy) return;
    if (activeBotCount <= 1) {
      showToast(t("bot.archiveLast"));
      return;
    }
    Alert.alert(
      t("bot.archiveTitle"),
      t("bot.archiveBody", { name: activeBotName ?? sessionTitle }),
      [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("bot.archive"),
          style: "destructive",
          onPress: () => {
            void archiveActiveBot();
          },
        },
      ],
    );
  }

  async function archiveActiveBot() {
    if (!activeBotId || !activeConnectionId || botEditBusy) return;
    if (!client?.listBots || !client.archiveBot) {
      showToast(t("bot.archiveFailed"));
      return;
    }
    setBotEditBusy(true);
    try {
      const bots = await client.listBots();
      const remaining = bots.filter((bot) => bot.id !== activeBotId);
      if (remaining.length === 0) {
        showToast(t("bot.archiveLast"));
        return;
      }
      await client.archiveBot(activeBotId);
      setActiveBotCount(remaining.length);
      void useBackendCatalogStore
        .getState()
        .refresh(activeConnectionId, { workspaces: false });
      setInfoOpen(false);
      if (remaining[0]) {
        await useWriterOpeningStore.getState().open({
          connectionId: activeConnectionId,
          kind: "personal",
          botId: remaining[0].id,
        });
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : t("bot.archiveFailed"));
    } finally {
      setBotEditBusy(false);
    }
  }

  const botEditSection = isPersonal ? (
    <BotEditFields
      initialName={activeBotName ?? sessionTitle}
      initialAvatar={activeBotAvatar}
      archiveDisabled={activeBotCount <= 1}
      busy={botEditBusy}
      onSave={(name, avatar) => {
        void saveActiveBot(name, avatar);
      }}
      onArchive={confirmArchiveActiveBot}
    />
  ) : null;

  const infoBodyContent = (
    <View style={styles.infoBody}>
      {currentSession && !isPersonal ? (
        <TouchableOpacity
          style={styles.switcherModelRow}
          activeOpacity={0.6}
          accessibilityRole="button"
          accessibilityLabel={t("chat.renameSession")}
          disabled={!renameSupported}
          onPress={() => {
            hapticTap("light");
            setRenameTarget(currentSession);
          }}
        >
          <Text style={styles.switcherModelLabel}>{t("chat.name")}</Text>
          <View style={[styles.infoNamePill, !renameSupported && styles.infoNamePillDisabled]}>
            <Text style={styles.infoNameText} numberOfLines={1}>
              {sessionTitle}
            </Text>
            <Text style={styles.infoNameChevron}>▾</Text>
          </View>
        </TouchableOpacity>
      ) : null}
      {provider ? (
        <>
          <TouchableOpacity
            style={styles.switcherModelRow}
            activeOpacity={canSwitchProvider ? 0.6 : 1}
            accessibilityRole={canSwitchProvider ? "button" : undefined}
            accessibilityLabel={t("model.provider")}
            accessibilityState={canSwitchProvider ? { expanded: providerOpen } : undefined}
            disabled={!canSwitchProvider}
            onPress={() => {
              if (!canSwitchProvider) return;
              hapticTap("light");
              setProviderOpen((open) => !open);
            }}
          >
            <Text style={styles.switcherModelLabel}>{t("model.provider")}</Text>
            {canSwitchProvider ? (
              <View style={styles.infoNamePill}>
                <Text style={styles.infoNameText} numberOfLines={1}>
                  {currentProviderLabel}
                </Text>
                <Text style={styles.infoNameChevron}>{providerOpen ? "▴" : "▾"}</Text>
              </View>
            ) : (
              <Text style={styles.infoValue} numberOfLines={1}>
                {currentProviderLabel}
              </Text>
            )}
          </TouchableOpacity>
          {providerOpen ? (
            <View style={styles.providerList}>
              {availableProviders.map((entry) => {
                const active = entry.provider === provider;
                const label =
                  entry.label === "Built-in"
                    ? t("connection.builtIn")
                    : entry.label === "Custom"
                      ? t("connection.apiPresetCustom")
                      : entry.label;
                return (
                  <PressableRow
                    key={entry.provider}
                    style={styles.providerRow}
                    onPress={() => {
                      void chooseProvider(entry.provider);
                    }}
                    scale={false}
                    haptic="selection"
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    accessibilityLabel={label}
                  >
                    <Text
                      style={[
                        styles.providerRowText,
                        active && styles.providerRowTextActive,
                      ]}
                    >
                      {label}
                    </Text>
                    {active ? <Icon name="check" size={15} color={theme.colors.text} /> : null}
                  </PressableRow>
                );
              })}
            </View>
          ) : null}
        </>
      ) : null}
      <View style={styles.switcherModelRow}>
        <Text style={styles.switcherModelLabel}>{t("chat.model")}</Text>
        <ModelSwitcher />
      </View>
      {model ? (
        <View style={styles.switcherModelRow}>
          <Text style={styles.switcherModelLabel}>{t("chat.reasoning")}</Text>
          {reasoningMeta?.supported ? (
            <View style={styles.reasoningChips}>
              {reasoningMeta.toggle !== false ? (
                <ThinkingChip
                  label={t("chat.reasoningOff")}
                  active={reasoningChoice.enabled !== true}
                  onPress={() => {
                    hapticTap("selection");
                    setModelReasoning(model, { enabled: false });
                  }}
                />
              ) : null}
              {reasoningEfforts.length === 0 ? (
                <ThinkingChip
                  label={t("chat.reasoningOn")}
                  active={reasoningChoice.enabled === true}
                  onPress={() => {
                    hapticTap("selection");
                    setModelReasoning(model, { enabled: true });
                  }}
                />
              ) : null}
              {reasoningEfforts.map((effort) => (
                <ThinkingChip
                  key={effort}
                  label={effortLabel(effort)}
                  active={
                    reasoningChoice.enabled === true &&
                    (reasoningChoice.effort ?? reasoningEfforts[0]) === effort
                  }
                  onPress={() => {
                    hapticTap("selection");
                    setModelReasoning(model, { enabled: true, effort });
                  }}
                />
              ))}
            </View>
          ) : (
            <Text style={styles.infoValue}>
              {t("chat.reasoningUnsupported")}
            </Text>
          )}
        </View>
      ) : null}
      {isPersonal ? (
        <View style={styles.switcherModelRow}>
          <Text style={styles.switcherModelLabel}>{t("chat.hideProcess")}</Text>
          <Switch
            value={quietProcess}
            onValueChange={(quiet) => {
              if (!activeConnectionId || !activeBotId) return;
              hapticTap("selection");
              useWorkspaceStore.getState().setBotQuietProcess(
                activeConnectionId,
                activeBotId,
                quiet,
              );
            }}
            trackColor={{ true: theme.colors.primary, false: theme.colors.border }}
            thumbColor={theme.colors.onPrimary}
            accessibilityLabel={t("chat.hideProcess")}
          />
        </View>
      ) : null}
      <SessionUsageRow />
      {currentSession && !isPersonal ? (
        <View style={styles.infoActions}>
          <TouchableOpacity
            style={[styles.infoAction, styles.infoActionDanger]}
            activeOpacity={0.6}
            accessibilityRole="button"
            onPress={() => {
              hapticTap("light");
              setInfoOpen(false);
              confirmDelete(currentSession);
            }}
          >
            <Icon name="archive" size={12} color={theme.colors.errorText} />
            <Text style={[styles.infoActionText, styles.infoActionDestructive]}>
              {t("chat.archive")}
            </Text>
          </TouchableOpacity>
        </View>
      ) : null}
    </View>
  );

  const Wrapper = avoidKeyboard ? KeyboardAvoidingView : View;
  const wrapperProps = avoidKeyboard
    ? { behavior: Platform.OS === "ios" ? ("padding" as const) : undefined }
    : {};

  return (
    <Wrapper style={[styles.container, containerStyle]} {...wrapperProps}>
      {showHeader ? (
        <View style={styles.header}>
          <View style={styles.headerLeft}>
            {isPersonal ? (
              <TouchableOpacity
                style={styles.headerSessionPicker}
                activeOpacity={0.6}
                accessibilityRole="button"
                accessibilityLabel={t("chat.sessionInfo")}
                accessibilityState={{ expanded: infoOpen }}
                onPress={() => {
                  hapticTap("light");
                  setInfoOpen((value) => !value);
                }}
              >
                <Text style={styles.headerTitle} numberOfLines={1}>{sessionTitle}</Text>
                <Icon name="toc" size={15} color={theme.colors.textMuted} />
              </TouchableOpacity>
            ) : (
              <TouchableOpacity
                style={styles.headerSessionPicker}
                activeOpacity={0.6}
                accessibilityRole="button"
                accessibilityLabel={t("chat.chooseSession", { title: sessionTitle })}
                accessibilityState={{ expanded: switcherOpen }}
                onPress={() => {
                  hapticTap("light");
                  setSwitcherOpen((value) => !value);
                }}
              >
                <Text style={styles.headerTitle} numberOfLines={1}>{sessionTitle}</Text>
                <Icon
                  name={switcherOpen ? "chevron-up" : "chevron-down"}
                  size={16}
                  color={theme.colors.textSecondary}
                />
              </TouchableOpacity>
            )}
            {isStreaming && (
              <>
                <RingSpinner size={14} />
                <Text style={styles.streamingBadge}>{t("chat.writing")}</Text>
              </>
            )}
            {!isStreaming && agentStatus === "idle" && (
              <Text style={styles.idleBadge}>{t("common.ready")}</Text>
            )}
            {showingCachedTranscript && (
              <Text style={styles.idleBadge}>{t("common.reconnecting")}</Text>
            )}
          </View>
          <ModelSwitcher />
        </View>
      ) : onRequestClose ? (
        isPersonal ? (
          <View pointerEvents="box-none" style={styles.personalHeaderLayer}>
            <View pointerEvents="none" style={styles.personalHeaderMask}>
              <Svg width="100%" height="100%" preserveAspectRatio="none">
                <Defs>
                  <LinearGradient id="personalHeaderFade" x1="0" y1="0" x2="0" y2="1">
                    <Stop offset="0" stopColor={theme.colors.background} stopOpacity={1} />
                    <Stop offset="0.36" stopColor={theme.colors.background} stopOpacity={1} />
                    <Stop offset="0.7" stopColor={theme.colors.background} stopOpacity={0.5} />
                    <Stop offset="1" stopColor={theme.colors.background} stopOpacity={0} />
                  </LinearGradient>
                </Defs>
                <Rect x="0" y="0" width="100%" height="100%" fill="url(#personalHeaderFade)" />
              </Svg>
            </View>
            <View pointerEvents="box-none" style={styles.personalHeaderRow}>
              <TouchableOpacity
                style={styles.personalCapsule}
                activeOpacity={localNeedsSetup ? 1 : 0.75}
                disabled={localNeedsSetup}
                accessibilityRole={localNeedsSetup ? undefined : "button"}
                accessibilityLabel={t("chat.sessionInfo")}
                accessibilityState={{ expanded: infoOpen }}
                onPress={() => {
                  hapticTap("light");
                  setSwitcherOpen(false);
                  setInfoOpen((v) => !v);
                }}
              >
                <View style={styles.personalCapsuleAvatar}>
                  <BotAvatar
                    avatar={activeBotAvatar}
                    size={28}
                    color={theme.colors.text}
                    animated={active}
                  />
                </View>
                <Text style={styles.personalCapsuleName} numberOfLines={1}>
                  {sessionTitle}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        ) : (
        <>
          <View style={styles.mobileHeader}>
            {/* Sessions live in the body like the file browser: minimize on the
                left opens them, the title's toc-shaped icon opens the details
                that used to sit behind the right "…" button. */}
            {switcherOpen || localNeedsSetup || isPersonal ? (
              <View style={styles.mobileHeaderSide} />
            ) : (
              <TouchableOpacity
                style={[styles.mobileHeaderSide, styles.mobileHeaderAction]}
                activeOpacity={0.6}
                accessibilityRole="button"
                accessibilityLabel={t("chat.openSessionList")}
                onPress={() => {
                  hapticTap("light");
                  setInfoOpen(false);
                  setSwitcherOpen(true);
                }}
                hitSlop={4}
              >
                <Icon name="minimize" size={18} strokeWidth={1.5} color={theme.colors.textSubtle} />
                {hasUnreadSession ? <View style={styles.mobileHeaderMinimizeDot} /> : null}
              </TouchableOpacity>
            )}
            {!isPersonal && switcherOpen ? (
              // Session list page: plain centred page title, no back button;
              // tapping the open session row returns to the conversation.
              <View style={styles.mobileHeaderCenter}>
                <Text style={styles.mobileHeaderTitle} numberOfLines={1}>
                  {t("chat.sessions")}
                </Text>
              </View>
            ) : localNeedsSetup ? (
              // Without a key the pane is a setup page: there is no session to
              // switch to and nothing to configure, so the title is a label.
              <View style={styles.mobileHeaderCenter}>
                <Text style={styles.mobileHeaderTitle} numberOfLines={1}>
                  {sessionTitle}
                </Text>
              </View>
            ) : (
            <TouchableOpacity
              style={styles.mobileHeaderCenter}
              activeOpacity={0.6}
              accessibilityRole="button"
              accessibilityLabel={t("chat.sessionInfo")}
              accessibilityState={{ expanded: infoOpen }}
              onPress={() => {
                hapticTap("light");
                setSwitcherOpen(false);
                setInfoOpen((v) => !v);
              }}
            >
              <View style={styles.mobileHeaderTitleRow} pointerEvents="none">
                <Text style={styles.mobileHeaderTitle} numberOfLines={1}>
                  {sessionTitle}
                </Text>
                {/* Outside the centring box so the name stays on the screen's
                    centre line; the toc icon hangs off its right edge. */}
                <View style={styles.mobileHeaderCaret}>
                  <Icon name="toc" size={16} color={theme.colors.textMuted} />
                </View>
              </View>
            </TouchableOpacity>
            )}
            <View style={styles.mobileHeaderSide} />
          </View>
        </>
        )
      ) : null}

      {(showHeader || onRequestClose) && (infoOpen || infoMounted) && !(isPersonal && !showHeader) ? (
        <Animated.View
          pointerEvents={infoOpen ? "auto" : "none"}
          style={[
            styles.switcherBackdrop,
            {
              top: inlinePanelTop,
              opacity: infoProgress.interpolate({
                inputRange: [0, 1],
                outputRange: [0, 0.65],
              }),
            },
          ]}
        >
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => {
              setInfoOpen(false);
            }}
            accessibilityRole="button"
            accessibilityLabel={t("chat.closeSessionList")}
          />
        </Animated.View>
      ) : null}
      {(showHeader || onRequestClose) && !isPersonal && switcherOpen ? (
        <View style={[styles.sessionPage, { top: inlinePanelTop }]}>
          <View style={styles.sessionToolbar}>
            <PressableRow
              style={styles.sessionPill}
              onPress={() => {
                hapticTap("light");
                // The session list is an inline page now, not a modal: the
                // picker opens on top and the list stays underneath, so after
                // creating a session we remain on the list.
                setNewSessionError(null);
                setNewSessionPickerOpen(true);
              }}
              scale={false}
              accessibilityRole="button"
              accessibilityLabel={t("chat.newSessionAccessibility")}
            >
              <Icon name="plus" size={13} color={theme.colors.textSecondary} />
              <Text style={styles.sessionPillText}>{t("chat.newSession")}</Text>
            </PressableRow>
            <PressableRow
              style={[styles.sessionPill, quietProcess && styles.sessionPillActive]}
              onPress={() => {
                if (!activeConnectionId || !cwd) return;
                hapticTap("light");
                useWorkspaceStore.getState().setQuietProcess(activeConnectionId, cwd, !quietProcess);
              }}
              scale={false}
              accessibilityRole="button"
              accessibilityState={{ selected: quietProcess }}
              accessibilityLabel={t("chat.hideProcess")}
            >
              <Icon
                name="eye-off"
                size={13}
                color={quietProcess ? theme.colors.text : theme.colors.textSecondary}
              />
              <Text style={[styles.sessionPillText, quietProcess && styles.sessionPillTextActive]}>
                {t("chat.hideProcess")}
              </Text>
            </PressableRow>
          </View>
          {showConnectionBanner ? (
            <View style={styles.sessionBanner}>
              <ConnectionBanner
                label={connectionBannerLabel}
                detail={connectionBannerDetail}
                status={connectionBannerStatus}
                stateLabel={sessionsFailed ? t("chat.sessionsLoadFailed") : undefined}
                message={connectionBannerMessage}
                actionLabel={
                  sessionsFailed
                    ? t("common.retry")
                    : connectionBannerStatus === "offline" || connectionBannerStatus === "error"
                      ? t("workspace.reconnect")
                      : null
                }
                onAction={sessionsFailed ? retryActiveSessions : reconnectActiveConnection}
              />
            </View>
          ) : null}
          {switcherError ? <Text style={styles.switcherError}>{switcherError}</Text> : null}
          <ScrollView
            style={styles.sessionList}
            contentContainerStyle={[
              styles.switcherListContent,
              // An empty list centres its one line; a filled one starts at the top.
              sessionSources.length === 0 ? styles.switcherListEmpty : null,
            ]}
            keyboardShouldPersistTaps="handled"
          >
            {sessionSources.length === 0 ? (
              <Text style={styles.switcherEmpty}>
                {sessionsLoading
                  ? t("chat.loadingSessions")
                  : cwd
                    ? t("chat.noSessions")
                    : t("chat.selectWorkspace")}
              </Text>
            ) : null}
            {sessionSources.map((section) => (
              <View key={section.key}>
                {!section.source.sessionsError &&
                (!section.source.sessionsLoaded || section.data.length === 0) ? (
                  <View style={styles.switcherSource}>
                    {!section.source.sessionsLoaded ? (
                      <Text style={styles.switcherLoadingText}>{t("chat.loadingSessions")}</Text>
                    ) : (
                      <Text style={styles.switcherEmpty}>{t("chat.noSessions")}</Text>
                    )}
                  </View>
                ) : null}
                {section.data.map((item) => {
                  const { connectionId, agent } = item;
                  const active = connectionId === activeConnectionId && agent.id === agentId;
                  const title = agent.title?.trim() || t("chat.newSessionTitle");
                  const activityKey = agentActivityKey(connectionId, agent.id);
                  // The open session's own store is authoritative: a slow or
                  // stale catalog snapshot must not leave it spinning after a
                  // turn has already settled.
                  const running = active
                    ? isStreaming
                    : agent.status === "running" || Boolean(runningSessions[activityKey]);
                  // A finished turn the reader has not opened yet. The active
                  // session clears its mark on view, so it never shows one.
                  const unread = !running && !active && Boolean(completedSessions[activityKey]);
                  return (
                    <TouchableOpacity
                      key={catalogItemKey(connectionId, `session:${agent.id}`)}
                      style={[styles.switcherRow, active && styles.switcherRowActive]}
                      activeOpacity={0.6}
                      accessibilityRole="button"
                      accessibilityLabel={`${title}, ${section.source.label}, ${agent.cwd}`}
                      accessibilityState={{ selected: active }}
                      onPress={() => {
                        hapticTap("selection");
                        void switchToSession(item);
                      }}
                      disabled={switcherBusy || newSessionBusy || opening || isSwitchingConnection}
                    >
                      <View style={styles.switcherStatus}>
                        {running ? (
                          <RingSpinner size={14} />
                        ) : (
                          <View style={styles.switcherGlyph}>
                            <Icon
                              name="chat-bubble"
                              size={15}
                              color={active ? theme.colors.text : theme.colors.textMuted}
                            />
                            {unread ? (
                              <View style={[styles.switcherUnread, { borderColor: dotRing }]} />
                            ) : null}
                          </View>
                        )}
                      </View>
                      <View style={styles.switcherRowBody}>
                        <Text style={[styles.switcherTitle, active && styles.switcherTitleActive]} numberOfLines={1}>
                          {title}
                        </Text>
                      </View>
                    </TouchableOpacity>
                  );
                })}
              </View>
            ))}
          </ScrollView>
        </View>
      ) : null}
      {(showHeader || onRequestClose) && infoMounted && !(isPersonal && !showHeader) ? (
        <Animated.View
          pointerEvents={infoOpen ? "auto" : "none"}
          style={[
            styles.switcherPanel,
            {
              top: inlinePanelTop,
              opacity: infoProgress,
              transform: [
                {
                  translateY: infoProgress.interpolate({
                    inputRange: [0, 1],
                    outputRange: [-6, 0],
                  }),
                },
              ],
            },
          ]}
        >
          {botEditSection}
          {infoBodyContent}
        </Animated.View>
      ) : null}
      {(showHeader || onRequestClose) && isPersonal && !showHeader ? (
        <HalfSheet
          visible={infoOpen}
          title={sessionTitle}
          onClose={() => setInfoOpen(false)}
          heightRatio={0.75}
        >
          {botEditSection}
          {infoBodyContent}
        </HalfSheet>
      ) : null}

      <ProviderModelPickerModal
        visible={newSessionPickerOpen && !isPersonal}
        initialProvider={provider}
        initialModel={model}
        allowProviderChange
        showModePicker
        title={t("chat.newSession")}
        confirmLabel={t("chat.create")}
        cwd={cwd}
        busy={newSessionBusy}
        error={newSessionError}
        onCancel={() => {
          if (newSessionBusy) return;
          setNewSessionError(null);
          setNewSessionPickerOpen(false);
        }}
        onConfirm={startNewSession}
      />

      <PromptDialog
        visible={renameTarget !== null}
        title={t("chat.renameSession")}
        placeholder={t("chat.sessionName")}
        initialValue={renameTarget?.agent.title?.trim() ?? ""}
        confirmLabel={t("common.save")}
        onCancel={() => setRenameTarget(null)}
        onSubmit={(value) => {
          if (!renameTarget) return;
          void renameSession(renameTarget, value);
        }}
      />

      {localNeedsSetup ? (
        <LocalSetupFallback />
      ) : (
        <>
          <AgentTranscript
            active={active}
            floatingHeader={isPersonal && !showHeader && Boolean(onRequestClose)}
          />
          <PendingPermissionCard />
        </>
      )}

      {/* The composer lives on both pages whether or not a model is set up:
          without one it sits disabled with the "not configured" hint, exactly
          as it does on the document page. */}
      {showInput && <ChatInput />}
    </Wrapper>
  );
});

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  container: {
    flex: 1,
    position: "relative",
    backgroundColor: theme.colors.backgroundSecondary,
  },
  permissionCard: {
    marginHorizontal: THEME.spacing.md,
    marginBottom: THEME.spacing.sm,
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: THEME.spacing.md,
    gap: 6,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    // Matches an assistant bubble: white on a light page, a lift off the dark
    // background rather than a hole in it.
    backgroundColor: theme.colors.chatAssistantBubble,
  },
  permissionTitle: {
    fontSize: 14,
    fontWeight: "600",
    color: theme.colors.text,
  },
  permissionText: {
    fontSize: 13,
    lineHeight: 18,
    color: theme.colors.textSecondary,
  },
  permissionBody: {
    gap: 6,
  },
  permissionQuestions: {
    gap: 14,
    marginTop: 2,
  },
  permissionQuestion: {
    gap: 6,
  },
  permissionQuestionHeader: {
    fontSize: 13,
    fontWeight: "600",
    color: theme.colors.text,
  },
  permissionOptions: {
    gap: 6,
  },
  permissionOption: {
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
    gap: 2,
  },
  permissionOptionText: {
    fontSize: 14,
    color: theme.colors.text,
  },
  permissionOptionDescription: {
    fontSize: 12,
    lineHeight: 16,
    color: theme.colors.textSecondary,
  },
  permissionOptionDescriptionSelected: {
    color: theme.colors.onPrimary,
  },
  permissionInputRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 4,
  },
  permissionInput: {
    flex: 1,
    minWidth: 0,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 7,
    fontSize: 14,
    color: theme.colors.text,
  },
  permissionActionDisabled: {
    opacity: 0.4,
  },
  permissionActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: 8,
    marginTop: 4,
  },
  permissionAction: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
  },
  permissionActionDeny: {
    backgroundColor: "transparent",
  },
  permissionActionText: {
    fontSize: 13,
    fontWeight: "500",
    color: theme.colors.text,
  },
  permissionActionTextDeny: {
    color: theme.colors.textSecondary,
  },
  permissionActionSelected: {
    borderColor: theme.colors.primary,
    backgroundColor: theme.colors.primary,
  },
  permissionActionTextSelected: {
    color: theme.colors.onPrimary,
    fontWeight: "600",
  },
  permissionConfirm: {
    borderColor: theme.colors.primary,
    backgroundColor: theme.colors.primary,
  },
  permissionConfirmText: {
    color: theme.colors.onPrimary,
    fontWeight: "600",
  },
  header: {
    zIndex: 21,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 48,
    paddingHorizontal: THEME.spacing.lg,
    paddingVertical: THEME.spacing.md,
    backgroundColor: theme.colors.background,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.border,
    gap: THEME.spacing.sm,
  },
  // A white tool surface over the muted transcript, matching the hierarchy of
  // the Files drawer without copying its exact content layout.
  personalHeaderLayer: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    // Below the info panel (20) and backdrop (19) so opening the bot info
    // never puts the fade mask over the panel; still above the transcript.
    zIndex: 19,
    alignItems: "center",
  },
  personalHeaderMask: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: 112,
  },
  personalHeaderRow: {
    alignSelf: "stretch",
    alignItems: "center",
    justifyContent: "center",
    paddingTop: 8,
  },
  personalCapsule: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    height: 42,
    maxWidth: 230,
    paddingLeft: 6,
    paddingRight: 15,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.borderSoft,
    backgroundColor: theme.colors.surfaceTranslucent,
    shadowColor: theme.colors.shadow,
    shadowOpacity: 0.12,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 3 },
    elevation: 4,
  },
  personalCapsuleAvatar: {
    position: "relative",
    width: 30,
    height: 30,
    alignItems: "center",
    justifyContent: "center",
  },
  personalCapsuleName: {
    flexShrink: 1,
    fontSize: 16,
    fontWeight: "600",
    letterSpacing: 0.1,
    color: theme.colors.text,
  },
  mobileHeader: {
    height: 52,
    zIndex: 21,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: THEME.spacing.xs,
    backgroundColor: theme.colors.background,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.borderSoft,
  },
  mobileHeaderSide: {
    width: 40,
    height: 34,
  },
  mobileHeaderEntryIcon: {
    width: 18,
    height: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  // Unread-session dot rides the top-right of the minimize button.
  mobileHeaderMinimizeDot: {
    position: "absolute",
    top: 6,
    right: 10,
    width: 4,
    height: 4,
    borderRadius: 2,
    backgroundColor: theme.colors.success,
  },
  mobileHeaderCenter: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  mobileHeaderTitleRow: {
    alignItems: "center",
    justifyContent: "center",
    minWidth: 0,
  },
  mobileHeaderCaret: {
    position: "absolute",
    right: -22,
    top: 0,
    bottom: 0,
    width: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  // The right-hand session caret; sized like the left spacer so the title keeps
  // the screen's centre line.
  mobileHeaderAction: {
    alignItems: "center",
    justifyContent: "center",
  },
  mobileHeaderTitle: {
    fontSize: 17,
    fontWeight: "500",
    letterSpacing: 0.2,
    color: theme.colors.text,
    flexShrink: 1,
    maxWidth: 220,
  },
  // Session switcher drops a slim list under the header when expanded. Lives
  // directly under the title bar, so switching feels contiguous with the title.
  switcherBackdrop: {
    position: "absolute",
    top: 52,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 19,
    backgroundColor: theme.colors.overlaySoft,
  },
  // Sessions live in the main body of the chat card, like the file browser on
  // the document page: the header swaps to back + "Sessions" and this fills
  // everything below the title bar. No dropdown, no modal sheet.
  sessionPage: {
    position: "absolute",
    top: 52,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 20,
    backgroundColor: theme.colors.background,
  },
  sessionList: {
    flex: 1,
  },
  sessionToolbar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
    paddingHorizontal: THEME.spacing.lg,
    paddingTop: THEME.spacing.sm,
    paddingBottom: THEME.spacing.xs,
    backgroundColor: theme.colors.background,
  },
  // The connection banner sits between the toolbar and the list, the same way
  // the workspace sidebar puts its banner above the workspace rows.
  sessionBanner: {
    paddingHorizontal: THEME.spacing.lg,
    paddingTop: THEME.spacing.sm,
    paddingBottom: THEME.spacing.sm,
  },
  sessionPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    // Matches an assistant bubble: white on a light page, a lift off the dark
    // background rather than a hole in it.
    backgroundColor: theme.colors.chatAssistantBubble,
  },
  sessionPillText: {
    fontSize: 12,
    fontWeight: "500",
    color: theme.colors.textSecondary,
  },
  sessionPillActive: {
    borderColor: theme.colors.primary,
    backgroundColor: theme.colors.surface,
  },
  sessionPillTextActive: {
    color: theme.colors.text,
    fontWeight: "600",
  },
  switcherPanel: {
    position: "absolute",
    top: 52,
    left: 0,
    right: 0,
    zIndex: 20,
    paddingHorizontal: THEME.spacing.lg,
    paddingTop: THEME.spacing.md,
    paddingBottom: THEME.spacing.sm,
    backgroundColor: theme.colors.background,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.borderSoft,
    borderBottomLeftRadius: 16,
    borderBottomRightRadius: 16,
    shadowColor: theme.colors.shadow,
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.08,
    shadowRadius: 16,
    elevation: 8,
    gap: 6,
  },
  switcherHeading: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 24,
    paddingHorizontal: THEME.spacing.xs,
  },
  switcherHeadingRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: THEME.spacing.sm,
  },
  switcherAdd: {
    width: 28,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 6,
  },
  switcherActionDisabled: {
    opacity: 0.35,
  },
  switcherHeadingText: {
    fontSize: 11,
    fontWeight: "600",
    letterSpacing: 0.08,
    textTransform: "uppercase",
    color: theme.colors.textMuted,
  },
  switcherListContent: {
    paddingTop: THEME.spacing.md,
    paddingBottom: THEME.spacing.lg,
  },
  switcherListEmpty: {
    flexGrow: 1,
    justifyContent: "center",
  },
  switcherSource: {
    paddingHorizontal: THEME.spacing.xs,
    paddingTop: THEME.spacing.md,
    paddingBottom: THEME.spacing.xs,
  },
  switcherError: {
    fontSize: 14,
    color: theme.colors.error,
    paddingVertical: THEME.spacing.xs,
  },
  switcherRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: THEME.spacing.md,
    paddingVertical: 8,
    paddingHorizontal: THEME.spacing.md,
    // Inset from the sheet's edges so the selected row reads as a rounded
    // card instead of a full-width band.
    marginHorizontal: THEME.spacing.md,
    marginVertical: 1,
    borderRadius: 10,
  },
  switcherTitle: {
    fontSize: 15,
    color: theme.colors.textSecondary,
  },
  switcherTitleActive: {
    fontWeight: "600",
    color: theme.colors.text,
  },
  switcherRowActive: {
    backgroundColor: theme.colors.surface,
  },
  switcherRowBody: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  switcherStatus: {
    width: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  switcherGlyph: {
    width: 18,
    height: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  switcherUnread: {
    position: "absolute",
    top: 1,
    right: 0,
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: theme.colors.success,
    borderWidth: 1,
  },
  switcherLoadingText: {
    fontSize: 15,
    color: theme.colors.textSecondary,
  },
  switcherEmpty: {
    fontSize: 15,
    color: theme.colors.textMuted,
    paddingVertical: THEME.spacing.sm,
    paddingHorizontal: THEME.spacing.lg,
    textAlign: "center",
  },
  infoBody: {
    paddingBottom: THEME.spacing.xs,
  },
  // Values the panel only reports. Same size and colour as the usage figures.
  infoValue: {
    flexShrink: 1,
    fontSize: 14,
    color: theme.colors.textSecondary,
    textAlign: "right",
  },
  providerList: {
    marginTop: 2,
    marginBottom: THEME.spacing.xs,
    borderRadius: THEME.radii.md,
    backgroundColor: theme.colors.backgroundSecondary,
    overflow: "hidden",
  },
  providerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 9,
    paddingHorizontal: THEME.spacing.md,
  },
  providerRowText: {
    fontSize: 14,
    color: theme.colors.textSecondary,
  },
  providerRowTextActive: {
    fontWeight: "600",
    color: theme.colors.text,
  },
  setupFallback: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 14,
    padding: 24,
  },
  setupHint: {
    fontSize: 14,
    lineHeight: 21,
    textAlign: "center",
    color: theme.colors.textMuted,
  },
  setupPill: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
  },
  setupPillText: {
    fontSize: 13,
    color: theme.colors.textSecondary,
  },
  reasoningChips: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: 6,
    flexShrink: 1,
  },
  thinkingChip: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    // Matches an assistant bubble: white on a light page, a lift off the dark
    // background rather than a hole in it.
    backgroundColor: theme.colors.chatAssistantBubble,
  },
  thinkingChipActive: {
    borderColor: theme.colors.primary,
    backgroundColor: theme.colors.primary,
  },
  thinkingChipText: {
    fontSize: 12,
    color: theme.colors.textSecondary,
  },
  thinkingChipTextActive: {
    color: theme.colors.onPrimary,
    fontWeight: "600",
  },
  infoActions: {
    marginTop: THEME.spacing.sm,
    paddingTop: THEME.spacing.sm,
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.borderSoft,
  },
  infoAction: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingVertical: 5,
    paddingHorizontal: 10,
    borderRadius: THEME.radii.full,
    backgroundColor: theme.colors.surface,
  },
  infoActionDanger: {
    backgroundColor: theme.colors.errorSoft,
  },
  infoActionText: {
    fontSize: 12,
    fontWeight: "500",
    color: theme.colors.textSecondary,
  },
  infoActionDestructive: {
    color: theme.colors.errorText,
  },
  switcherFooter: {
    marginTop: THEME.spacing.sm,
    paddingTop: THEME.spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.borderSoft,
  },
  switcherModelRow: {
    minHeight: 36,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: THEME.spacing.md,
    paddingHorizontal: THEME.spacing.xs,
  },
  switcherModelLabel: {
    fontSize: 14,
    color: theme.colors.textMuted,
  },
  // The session name reads as the same pill as the model beside it: one line,
  // chevron on the right, because tapping it opens the rename prompt.
  infoNamePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: THEME.spacing.xs,
    paddingHorizontal: THEME.spacing.sm,
    paddingVertical: 4,
    borderRadius: THEME.radii.full,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.backgroundSecondary,
    maxWidth: 260,
  },
  infoNamePillDisabled: {
    opacity: 0.45,
  },
  infoNameText: {
    flexShrink: 1,
    fontSize: 14,
    color: theme.colors.textSecondary,
  },
  infoNameChevron: {
    fontSize: 12,
    color: theme.colors.textMuted,
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: THEME.spacing.sm,
    flexShrink: 1,
    minWidth: 0,
  },
  headerSessionPicker: {
    flexDirection: "row",
    alignItems: "center",
    gap: THEME.spacing.xs,
    flexShrink: 1,
    minWidth: 0,
  },
  headerTitle: {
    flexShrink: 1,
    fontSize: 17,
    fontWeight: "600",
    color: theme.colors.text,
  },
  streamingBadge: {
    fontSize: 14,
    color: theme.colors.primary,
    fontWeight: "500",
    backgroundColor: theme.colors.surface,
    paddingHorizontal: THEME.spacing.sm,
    paddingVertical: 3,
    borderRadius: THEME.radii.full,
  },
  idleBadge: {
    fontSize: 14,
    color: theme.colors.textMuted,
    backgroundColor: theme.colors.backgroundSecondary,
    paddingHorizontal: THEME.spacing.sm,
    paddingVertical: 3,
    borderRadius: THEME.radii.full,
  },
  olderHistory: {
    alignItems: "center",
    paddingVertical: THEME.spacing.md,
  },
  transcriptWrap: {
    flex: 1,
    minHeight: 0,
  },
  statusTapCatcher: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  statusTapCatcherContent: {
    height: 4000,
  },
  messageList: {
    flex: 1,
  },
  jumpWrap: {
    position: "absolute",
    // The halo is centred on the button, so the wrap is offset by the
    // difference between the two radii to keep the button itself at 18pt.
    bottom: -21,
    left: 0,
    right: 0,
    height: 110,
    alignItems: "center",
    justifyContent: "center",
  },
  jumpGlow: {
    position: "absolute",
  },
  jumpButton: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  pendingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginHorizontal: THEME.spacing.xs,
    paddingHorizontal: THEME.spacing.xs,
    paddingVertical: 7,
  },
  pendingRowQuiet: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    marginHorizontal: THEME.spacing.sm,
    paddingVertical: 7,
  },
  pendingRowQuietPressed: {
    opacity: 0.55,
  },
  pendingLabel: {
    fontSize: 12,
    fontWeight: "600",
    color: theme.colors.textMuted,
  },
  messageListContent: {
    // The list is inverted, so paddingTop is the visual bottom near the dock.
    paddingTop: 12,
    paddingBottom: 6,
    paddingHorizontal: 6,
  },
  // Clear the floating bot capsule and its fade mask at the visual top.
  messageListContentFloating: {
    paddingBottom: 64,
  },
});
