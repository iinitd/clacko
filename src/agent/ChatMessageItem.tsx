import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Image, Pressable, View, Text, StyleSheet } from "react-native";
import * as Clipboard from "expo-clipboard";
import { THEME } from "../styles/theme";
import { useI18n } from "../i18n";
import { PressableRow, hapticTap } from "../components/PressableRow";
import { HalfSheet } from "../components/HalfSheet";
import { ActivityDot } from "../components/TypingDots";
import { MessageAvatar } from "../components/MessageAvatar";
import { Icon } from "../components/Icon";
import { MarkdownText, markdownPlainText } from "../components/MarkdownText";
import { SelectableText } from "../components/SelectableText";
import { hapticLongPress, SelectableSheet } from "../components/SelectableSheet";
import { ImageViewer } from "../components/ImageViewer";
import { summarizeActivity } from "../hooks/use-agent-progress";
import { useSessionStore } from "../stores/session-store";
import type { StreamItem, ThoughtItem, ToolCallItem } from "../types/stream";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

interface Props {
  item: StreamItem;
  avatar?: string | null;
  showAssistantAvatar?: boolean;
  showUserAvatar?: boolean;
  onRetry?: (text: string) => void;
}

// A collapsed activity row for a run of tool calls: shows only how many steps
// ran and what the latest step is doing, so a burst of edits stays a single
// compact line instead of stacking one bulky row per call. When the agent is
// still streaming (and this is the newest row), the leading glyph is a spinner
// so the step row itself doubles as the "AI is working" indicator — no
// separate badge needed below the list.
type ActivityItem = ThoughtItem | ToolCallItem;

function StatusDot({ status }: { status: ToolCallItem["status"] }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View
      style={[
        styles.statusDot,
        status === "failed" ? styles.statusDotFailed : null,
      ]}
    />
  );
}

/**
 * The header line of one step in the activity sheet: the kind on the left, the
 * content on the right, one line each. It is its own child of the sheet's
 * scroll view so it can stay pinned while a long reasoning body scrolls under
 * it.
 */
function toolHeaderText(item: ToolCallItem): string {
  const detail = item.detail?.trim();
  if (detail) return detail;
  const input = item.input as Record<string, unknown> | undefined;
  if (input && typeof input === "object") {
    for (const key of ["command", "cmd"]) {
      const value = input[key];
      if (typeof value === "string" && value.trim()) return value.trim();
    }
    for (const key of ["filePath", "path", "file", "pattern", "query", "url"]) {
      const value = input[key];
      if (typeof value === "string" && value.trim()) return value.trim();
    }
  }
  return item.name;
}

type ToolPart = {
  key: string;
  value: string;
  kind: "code" | "inline" | "text";
};

const CODE_KEYS = new Set([
  "command",
  "cmd",
  "content",
  "newstring",
  "oldstring",
  "patch",
  "diff",
  "code",
  "source",
  "script",
]);
const INLINE_KEYS = new Set([
  "filepath",
  "path",
  "file",
  "filename",
  "directory",
  "cwd",
  "pattern",
  "query",
  "url",
  "glob",
  "include",
  "exclude",
]);
const PROSE_KEYS = new Set(["description", "message", "reason", "explanation", "prompt"]);

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[_-]/g, "");
}

function formatToolValue(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") return value.trim() ? value : null;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

// OpenCode and the built-in agent send questions as a tool call. The input is
// a structured list, so printing it as JSON buries the question and every
// option in punctuation. Show the same text the card shows.
const objectOf = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

function questionToolParts(item: ToolCallItem): ToolPart[] | null {
  const input = item.input;
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const record = input as Record<string, unknown>;
  const questions = Array.isArray(record.questions) ? record.questions : null;
  if (questions) {
    const parts: ToolPart[] = [];
    for (const [index, raw] of questions.entries()) {
      const question = objectOf(raw);
      const title = typeof question.header === "string" && question.header.trim()
        ? question.header
        : `Question ${index + 1}`;
      const lines = [typeof question.question === "string" ? question.question : ""].filter(Boolean);
      if (Array.isArray(question.options)) {
        for (const rawOption of question.options) {
          const option = objectOf(rawOption);
          const text = [option.label, option.description]
            .filter((value): value is string => typeof value === "string" && Boolean(value.trim()))
            .join(" — ");
          if (text) lines.push(`• ${text}`);
        }
      }
      parts.push({ key: title, value: lines.join("\n"), kind: "text" });
    }
    return parts.length > 0 ? parts : null;
  }
  if (typeof record.question === "string" && Array.isArray(record.options)) {
    const lines = [record.question];
    for (const option of record.options) {
      if (typeof option === "string") lines.push(`• ${option}`);
    }
    return [{ key: "", value: lines.join("\n"), kind: "text" }];
  }
  return null;
}

function toolParts(item: ToolCallItem): ToolPart[] {
  const parts: ToolPart[] = [];
  const name = item.name.trim() || "Tool";
  const normalizedName = normalizeKey(name);
  if (normalizedName === "question" || normalizedName === "askuser") {
    const questions = questionToolParts(item);
    if (questions) return questions;
  }
  const detail = item.detail?.trim();
  // Only needed when the long-name header falls back to "Tool".
  if (name.length > 10 && detail) {
    parts.push({ key: "Detail", value: detail, kind: "text" });
  }

  const input = item.input;
  if (input && typeof input === "object" && !Array.isArray(input)) {
    for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
      const text = formatToolValue(value);
      if (text === null) continue;
      const normalized = normalizeKey(key);
      let kind: ToolPart["kind"] = "text";
      if (typeof value === "object") kind = "code";
      else if (CODE_KEYS.has(normalized)) kind = "code";
      else if (INLINE_KEYS.has(normalized)) kind = "inline";
      else if (PROSE_KEYS.has(normalized)) kind = "text";
      else if (text.includes("\n")) kind = "code";
      parts.push({ key, value: text, kind });
    }
    return parts;
  }

  const text = formatToolValue(input);
  if (text !== null) {
    const code = typeof input !== "string" || text.includes("\n");
    parts.push({ key: "", value: text, kind: code ? "code" : "text" });
  }
  return parts;
}

function ToolCodeBlock({ label, code }: { label: string; code: string }) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  return (
    <View style={styles.codeBlock}>
      <View style={styles.codeHeader}>
        {label ? <Text style={styles.codeLabel}>{label}</Text> : <View style={styles.codeHeaderSpacer} />}
        <PressableRow
          style={styles.codeCopy}
          onPress={() => {
            hapticTap("light");
            void Clipboard.setStringAsync(code).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1400);
            });
          }}
          haptic="light"
          scale={false}
          accessibilityRole="button"
          accessibilityLabel={copied ? t("chat.codeCopied") : t("chat.copyCode")}
        >
          <Icon
            name={copied ? "check" : "copy"}
            size={13}
            color={copied ? theme.colors.success : theme.colors.textMuted}
          />
        </PressableRow>
      </View>
      <SelectableText text={code} style={styles.codeText} />
    </View>
  );
}

const ToolStepBody = memo(function ToolStepBody({ item }: { item: ToolCallItem }) {
  const styles = useThemedStyles(makeStyles);
  const parts = toolParts(item);
  if (parts.length === 0) {
    return (
      <SelectableText
        text="No additional input."
        style={[styles.stepBody, styles.stepBodyMuted]}
      />
    );
  }
  return (
    <View style={styles.stepBodyWrap}>
      {parts.map((part, index) =>
        part.kind === "code" ? (
          <ToolCodeBlock
            key={`${part.key}-${index}`}
            label={part.key}
            code={part.value}
          />
        ) : part.kind === "inline" ? (
          <SelectableText
            key={`${part.key}-${index}`}
            text={part.key ? `${part.key}: ${part.value}` : part.value}
            style={styles.inlineLine}
          />
        ) : (
          <SelectableText
            key={`${part.key}-${index}`}
            text={part.key ? `${part.key}: ${part.value}` : part.value}
            style={styles.plainLine}
          />
        ),
      )}
    </View>
  );
});

// Shared column width for the step label and its body indentation.
const STEP_LABEL_WIDTH = 84;
// Activity labels read as tags — "THINKING" or a command name — so they are set
// in capitals and tool ids are not spelled out or translated separately.
function activityLabel(text: string): string {
  return text.toUpperCase();
}

const ActivityStepHeader = memo(function ActivityStepHeader({
  item,
  first,
  open,
  onToggle,
}: {
  item: ActivityItem;
  first: boolean;
  open: boolean;
  onToggle: (id: string, nextOpen: boolean) => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  const isThought = item.kind === "thought";
  const isTool = item.kind === "tool_call";
  const toolName = activityLabel(
    isTool ? item.name.trim() || t("chat.tool") : t("chat.tool"),
  );
  // A long tool id would just ellipsize in the fixed label column. Put the
  // generic "Tool" on the left and use the right side for the full name.
  const longToolName = isTool && toolName.length > 10;
  const text = isThought
    ? item.text.trim() || "…"
    : longToolName
      ? toolName
      : toolHeaderText(item);
  const failed = isTool && item.status === "failed";
  const label = activityLabel(
    isThought ? "Thinking" : longToolName ? t("chat.tool") : toolName,
  );
  return (
    <Pressable
      style={({ pressed }) => [
        styles.stepRow,
        first ? null : styles.stepDivider,
        // No fill: a surface shift under a pinned header reads as a block of
        // grey sliding over the list. Dimming the row's own text is enough.
        pressed ? styles.stepRowPressed : null,
      ]}
      onPressIn={() => hapticTap("light")}
      onPress={() => onToggle(item.id, !open)}
      accessibilityRole="button"
      accessibilityLabel={`${isThought ? "Thinking" : toolName}. ${
        open ? t("chat.collapseStep") : t("chat.expandStep")
      }`}
      accessibilityState={{ expanded: open }}
    >
      <Text
        style={[styles.stepLabel, failed ? styles.stepFailed : null]}
        numberOfLines={1}
        ellipsizeMode="tail"
      >
        {label}
      </Text>
      <Text
        style={[styles.stepPreview, failed ? styles.stepFailed : null]}
        numberOfLines={1}
      >
        {text}
      </Text>
      <Icon
        name={open ? "chevron-up" : "chevron-down"}
        size={14}
        color={theme.colors.textMuted}
      />
    </Pressable>
  );
});

/**
 * Throttles the text rendered for the step that is still streaming. Chunks
 * arrive far faster than the screen can lay out a long paragraph, and every
 * update relayouts the whole expanded body inside the sheet's scroll view.
 * The reading surface only needs a handful of updates per second; the final
 * text is rendered at full fidelity once the step settles.
 */
function useThrottledText(text: string, active: boolean, intervalMs = 120): string {
  const [shown, setShown] = useState(text);
  const latest = useRef(text);
  const shownRef = useRef(text);
  latest.current = text;
  useEffect(() => {
    if (!active) return;
    shownRef.current = latest.current;
    setShown(latest.current);
    const timer = setInterval(() => {
      if (latest.current === shownRef.current) return;
      shownRef.current = latest.current;
      setShown(latest.current);
    }, intervalMs);
    return () => clearInterval(timer);
  }, [active, intervalMs]);
  return active ? shown : text;
}

const ThoughtBody = memo(function ThoughtBody({
  text,
  streaming,
}: {
  text: string;
  streaming: boolean;
}) {
  const styles = useThemedStyles(makeStyles);
  // A non-editable multiline TextInput (SelectableText) lays the text out
  // twice: once natively and once in the hidden measuring Text. While the
  // text is still growing that doubles the cost of every chunk, so stream it
  // as plain Text and switch to SelectableText once it is final.
  const shown = useThrottledText(text, streaming);
  if (!streaming) {
    return <SelectableText text={text} style={styles.stepBody} />;
  }
  return <Text style={styles.stepBody}>{shown || "…"}</Text>;
});

/**
 * The activity run as a sheet: every step labelled and separated, the step the
 * turn is on expanded by default. Shared by the inline activity row and the
 * quiet-mode dots so a hidden process can still be opened on demand.
 */
export function ActivitySheet({
  visible,
  items,
  onClose,
}: {
  visible: boolean;
  items: ActivityItem[];
  onClose: () => void;
}) {
  const { t } = useI18n();
  // The sheet opens the step the turn is actually on by default.
  const latest = items[items.length - 1];
  const autoOpenId = latest?.id;
  // Steps the reader has opened or closed by hand; everything else follows the
  // automatic rule above.
  const [manualOpen, setManualOpen] = useState<Record<string, boolean>>({});
  const toggleItem = useCallback((id: string, nextOpen: boolean) => {
    setManualOpen((prev) => ({ ...prev, [id]: nextOpen }));
  }, []);
  // Every step contributes a header and a body, so the indices depend only on
  // the count. A fresh array on every streamed chunk makes the native scroll
  // view re-apply its sticky headers for no change.
  const stickyHeaderIndices = useMemo(
    () => items.map((_, index) => index * 2),
    [items.length],
  );
  return (
    <HalfSheet
      visible={visible}
      title={t("chat.activity")}
      onClose={onClose}
      scrollToEndOnOpen
      // Header and body are separate children, two per step, so the headers
      // sit at the even indices and stay pinned while their body scrolls.
      stickyHeaderIndices={stickyHeaderIndices}
    >
      {items.flatMap((item, index) => {
        const expanded = manualOpen[item.id] ?? item.id === autoOpenId;
        return [
          <ActivityStepHeader
            key={`${item.id}-header`}
            item={item}
            first={index === 0}
            open={expanded}
            onToggle={toggleItem}
          />,
          expanded ? (
            item.kind === "thought" ? (
              <ThoughtBody
                key={`${item.id}-body`}
                text={item.text.trim() || "…"}
                streaming={item.status === "loading"}
              />
            ) : (
              <ToolStepBody key={`${item.id}-body`} item={item} />
            )
          ) : (
            <View key={`${item.id}-body`} />
          ),
        ];
      })}
    </HalfSheet>
  );
}

/**
 * A run of reasoning and tool calls, in the order they happened. Collapsed it
 * is one two-line row built from the newest step; expanding opens a half sheet
 * with the whole run, each step labelled and separated.
 */
export const ActivityRow = memo(function ActivityRow({
  items,
  streaming,
}: {
  items: ActivityItem[];
  streaming?: boolean;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const latest = items[items.length - 1]!;
  // The row is live while the turn runs, and also while the newest step itself
  // is still being produced — a thought can arrive before the streaming flag
  // settles, and that should still read as working.
  const live =
    Boolean(streaming) ||
    (latest.kind === "thought"
      ? latest.status === "loading"
      : latest.status === "running");
  // One implementation for the transcript row and the document banner: the
  // header names the newest action honestly, the body carries the most recent
  // reasoning, and a command name never stands in for the agent's own words.
  const summary = summarizeActivity(items);
  const headerLabel = summary?.label ?? "";
  const preview = summary?.preview ?? "";
  return (
    <>
      <PressableRow
        style={styles.activityRow}
        // A full-row grey tint reads as a block sliding over the transcript.
        // Dimming the row's own content is enough to acknowledge the press.
        pressTint={false}
        pressedStyle={styles.activityRowPressed}
        onPress={() => setOpen(true)}
        // Either gesture opens the run; a tap is the quick one, a hold is what
        // people try when they want to read without navigating.
        onLongPress={() => setOpen(true)}
        delayLongPress={300}
        haptic="light"
        scale={false}
        accessibilityRole="button"
        accessibilityLabel={t("chat.showActivity")}
      >
        <View style={styles.activityHeader}>
          <ActivityDot
            running={live}
            color={
              latest.kind === "tool_call" && latest.status === "failed"
                ? theme.colors.error
                : theme.colors.activityMuted
            }
          />
          <Text style={styles.activityLabel} numberOfLines={1}>
            {headerLabel}
          </Text>
          {items.length > 1 ? (
            <Text style={styles.activityMeta}>{t("chat.steps", { count: items.length })}</Text>
          ) : null}
        </View>
        {preview ? (
          <View style={styles.activityQuote}>
            <View style={styles.activityQuoteBar} />
            <Text style={styles.activityPreview} numberOfLines={2}>
              {preview}
            </Text>
          </View>
        ) : null}
      </PressableRow>
      <ActivitySheet visible={open} items={items} onClose={() => setOpen(false)} />
    </>
  );
});

const AssistantBubble = memo(function AssistantBubble({
  text,
  timestamp,
  avatar,
  showAvatar = false,
}: {
  text: string;
  timestamp?: string;
  avatar?: string | null;
  showAvatar?: boolean;
}) {
  const styles = useThemedStyles(makeStyles);
  const { t } = useI18n();
  const cwd = useSessionStore((state) => state.cwd);
  const [open, setOpen] = useState(false);
  const plain = useMemo(() => markdownPlainText(text), [text]);
  const bubble = (
    <Pressable
      style={[
        styles.message,
        styles.assistantMessage,
        showAvatar ? styles.assistantMessageWithAvatar : null,
      ]}
      delayLongPress={250}
      onLongPress={() => {
        hapticLongPress();
        setOpen(true);
      }}
    >
      <MarkdownText text={text} cwd={cwd} />
    </Pressable>
  );
  return (
    <>
      {showAvatar ? (
        <View style={styles.assistantRow}>
          <MessageAvatar role="assistant" avatar={avatar} />
          {bubble}
        </View>
      ) : (
        bubble
      )}
      <SelectableSheet
        visible={open}
        text={plain}
        timestamp={timestamp}
        onClose={() => setOpen(false)}
      />
    </>
  );
});

const UserBubble = memo(function UserBubble({
  text,
  images,
  timestamp,
  showAvatar = false,
}: {
  text: string;
  images?: string[];
  timestamp?: string;
  showAvatar?: boolean;
}) {
  const styles = useThemedStyles(makeStyles);
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const hasText = text.trim().length > 0;
  const bubble = (
    <Pressable
      style={[
        styles.message,
        styles.userMessage,
        showAvatar && styles.userMessageWithAvatar,
      ]}
      delayLongPress={250}
      onLongPress={
        hasText
          ? () => {
              hapticLongPress();
              setOpen(true);
            }
          : undefined
      }
    >
      {images && images.length > 0 ? (
        <View style={styles.userImages}>
          {images.map((uri, index) => (
            <Pressable
              key={`${index}-${uri.length}`}
              onPress={() => {
                hapticTap("light");
                setViewerIndex(index);
              }}
              accessibilityRole="imagebutton"
              accessibilityLabel={t("chat.openImage", { index: index + 1, count: images.length })}
            >
              <Image
                source={{ uri }}
                style={styles.userImage}
                resizeMode="cover"
              />
            </Pressable>
          ))}
        </View>
      ) : null}
      {hasText ? <Text style={styles.userText}>{text}</Text> : null}
    </Pressable>
  );
  return (
    <>
      {showAvatar ? (
        <View style={styles.userRow}>
          {bubble}
          <MessageAvatar role="user" />
        </View>
      ) : (
        bubble
      )}
      <SelectableSheet
        visible={open}
        text={text}
        timestamp={timestamp}
        onClose={() => setOpen(false)}
      />
      <ImageViewer
        images={images ?? []}
        index={viewerIndex}
        onClose={() => setViewerIndex(null)}
      />
    </>
  );
});

const InterruptedNotice = memo(function InterruptedNotice({
  item,
  onRetry,
}: {
  item: Extract<StreamItem, { kind: "error" }>;
  onRetry?: (text: string) => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const { t } = useI18n();
  const canRetry = Boolean(item.retryText && onRetry);
  return (
    <View style={styles.notice}>
      <Text style={styles.noticeText}>{t("chat.turnInterrupted")}</Text>
      {canRetry ? (
        <PressableRow
          style={styles.noticeRetry}
          onPress={() => onRetry?.(item.retryText!)}
          haptic="light"
          scale={false}
          accessibilityRole="button"
          accessibilityLabel={t("chat.retryTurn")}
        >
          <Text style={styles.noticeRetryText}>{t("chat.retryTurn")}</Text>
        </PressableRow>
      ) : null}
    </View>
  );
});

export const ChatMessageItem = memo(function ChatMessageItem({
  item,
  avatar,
  showAssistantAvatar,
  showUserAvatar,
  onRetry,
}: Props) {
  const styles = useThemedStyles(makeStyles);
  switch (item.kind) {
    case "user_message":
      // An image-only prompt has no text but still needs its bubble.
      return item.text.trim() || (item.images?.length ?? 0) > 0 ? (
        <UserBubble
          text={item.text}
          images={item.images}
          timestamp={item.timestamp}
          showAvatar={showUserAvatar}
        />
      ) : null;
    case "assistant_message":
      return (
        <AssistantBubble
          text={item.text || "..."}
          timestamp={item.timestamp}
          avatar={avatar}
          showAvatar={Boolean(showAssistantAvatar)}
        />
      );
    case "thought":
      return (
        <View style={[styles.message, styles.thoughtMessage]}>
          <Text style={styles.thoughtText} selectable numberOfLines={2}>
            {item.text ? item.text : item.status === "loading" ? "Thinking…" : "…"}
          </Text>
        </View>
      );
    case "tool_call":
      // Tool calls are normally collapsed into ToolActivityRow by the panel;
      // this fallback keeps a single stray call compact.
      return (
        <View style={styles.toolMessage}>
          <StatusDot status={item.status} />
          <Text style={styles.toolText} numberOfLines={1}>
            {item.detail?.trim() || item.name}
          </Text>
        </View>
      );
    case "error":
      if (item.interrupted) return <InterruptedNotice item={item} onRetry={onRetry} />;
      return (
        <View style={[styles.message, styles.errorMessage]}>
          <Text style={styles.errorText} selectable>⚠ {item.message}</Text>
        </View>
      );
  }
});

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  message: {
    marginVertical: 5,
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: 10,
    borderRadius: THEME.radii.xl,
    maxWidth: "90%",
  },
  userMessage: {
    alignSelf: "flex-end",
    backgroundColor: theme.colors.chatUserBubble,
  },
  userRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "flex-end",
    alignSelf: "stretch",
    gap: 8,
    marginVertical: 5,
  },
  userMessageWithAvatar: {
    alignSelf: "flex-start",
    flexShrink: 1,
    maxWidth: "76%",
    minWidth: 0,
    marginVertical: 0,
  },
  userImages: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    marginBottom: 6,
  },
  userImage: {
    width: 140,
    height: 140,
    borderRadius: 12,
    backgroundColor: theme.colors.surface,
  },
  userText: {
    color: theme.colors.text,
    fontSize: 16,
    lineHeight: 24,
  },
  assistantRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    alignSelf: "stretch",
    gap: 8,
    marginVertical: 5,
  },
  assistantMessage: {
    // Stretch rather than shrink-wrap: rich content (tables, code, lists)
    // measures unreliably when the bubble's width depends on its own text, and
    // a stale measurement wraps a reply into a narrow column.
    alignSelf: "stretch",
    backgroundColor: theme.colors.chatAssistantBubble,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
  },
  assistantMessageWithAvatar: {
    width: "76%",
    maxWidth: "76%",
    minWidth: 0,
    marginVertical: 0,
  },
  assistantText: {
    color: theme.colors.text,
    fontSize: 16,
    lineHeight: 24,
  },
  thoughtMessage: {
    alignSelf: "flex-start",
    backgroundColor: "transparent",
    paddingVertical: 2,
    paddingHorizontal: THEME.spacing.xs,
  },
  thoughtText: {
    color: theme.colors.textMuted,
    fontSize: 14,
    fontStyle: "italic",
    lineHeight: 20,
  },
  activityRow: {
    alignSelf: "stretch",
    marginHorizontal: THEME.spacing.xs,
    paddingHorizontal: THEME.spacing.xs,
    paddingVertical: 7,
  },
  // Same cue as the step rows inside the sheet: the content lightens instead of
  // painting a grey plate under a half-transparent row.
  activityRowPressed: {
    opacity: 0.7,
  },
  // Only the content sits inside the rule; the label line reads as a caption.
  // The rule's centre sits on the indicator's centre: the 14pt dot slot centres
  // its dot at 7, so a 2pt rule starts at 6. The text then lands on the label.
  activityQuote: {
    marginTop: 4,
    marginLeft: 6,
    paddingLeft: THEME.spacing.sm + 4,
  },
  // Same colour as the muted preview text, faded here instead of owning a
  // theme token of its own.
  activityQuoteBar: {
    position: "absolute",
    left: 0,
    top: 0,
    bottom: 0,
    width: 2,
    borderRadius: 1,
    backgroundColor: theme.colors.textSubtle,
    opacity: 0.35,
  },
  activityHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  activityMeta: {
    fontSize: 11,
    color: theme.colors.textMuted,
  },
  toolMessage: {
    flexDirection: "row",
    alignItems: "center",
  },
  statusDot: {
    width: 4,
    height: 4,
    borderRadius: 2,
    backgroundColor: theme.colors.border,
  },
  statusDotFailed: {
    backgroundColor: theme.colors.error,
  },
  toolText: {
    color: theme.colors.textMuted,
    fontSize: 13,
    opacity: 0.8,
  },
  activityLabel: {
    fontSize: 12,
    fontWeight: "600",
    color: theme.colors.textMuted,
  },
  activityPreview: {
    // One step lighter than the muted token: the preview is context, not copy.
    color: theme.colors.textSubtle,
    fontSize: 14,
    lineHeight: 19,
  },
  errorMessage: {
    alignSelf: "flex-start",
    backgroundColor: theme.colors.errorSoft,
  },
  errorText: {
    color: theme.colors.error,
    fontSize: 15,
    lineHeight: 22,
  },
  // A turn the system cut short: a calm surface note with one action, not an
  // error bubble. Same visual weight as the activity rows around it.
  notice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginVertical: 6,
    marginHorizontal: THEME.spacing.md,
    paddingHorizontal: THEME.spacing.md,
    paddingVertical: 9,
    borderRadius: THEME.radii.lg,
    backgroundColor: theme.colors.backgroundSecondary,
  },
  noticeText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 19,
    color: theme.colors.textMuted,
  },
  noticeRetry: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: THEME.radii.full,
    backgroundColor: theme.colors.surface,
  },
  noticeRetryText: {
    fontSize: 13,
    fontWeight: "600",
    color: theme.colors.text,
  },
  stepDivider: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border,
  },
  stepRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: THEME.spacing.sm,
    paddingVertical: 9,
    // Pinned headers must cover the text scrolling underneath them.
    backgroundColor: theme.colors.background,
  },
  stepRowPressed: {
    opacity: 0.7,
  },
  // Fixed width so every step's content starts on the same column.
  stepLabel: {
    width: STEP_LABEL_WIDTH,
    fontSize: 12,
    fontWeight: "600",
    color: theme.colors.textMuted,
  },
  stepPreview: {
    flex: 1,
    fontSize: 14,
    lineHeight: 20,
    color: theme.colors.textSecondary,
  },
  stepFailed: {
    color: theme.colors.error,
  },
  // Sits on the content column, not under the label.
  stepBody: {
    marginLeft: STEP_LABEL_WIDTH + THEME.spacing.sm,
    marginTop: -2,
    paddingBottom: 10,
    fontSize: 14,
    lineHeight: 22,
    color: theme.colors.text,
  },
  stepBodyMuted: {
    color: theme.colors.textMuted,
  },
  stepBodyWrap: {
    marginLeft: STEP_LABEL_WIDTH + THEME.spacing.sm,
    marginTop: -2,
    paddingBottom: 10,
    gap: 8,
  },
  codeBlock: {
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 9,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.backgroundSecondary,
  },
  codeHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  codeHeaderSpacer: {
    flex: 1,
  },
  codeLabel: {
    flex: 1,
    fontFamily: THEME.fonts.mono,
    fontSize: 10,
    letterSpacing: 0.5,
    textTransform: "uppercase",
    color: theme.colors.textMuted,
  },
  codeCopy: {
    width: 24,
    height: 24,
    borderRadius: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  codeText: {
    fontFamily: THEME.fonts.mono,
    fontSize: 12,
    lineHeight: 18,
    color: theme.colors.text,
  },
  inlineLine: {
    fontFamily: THEME.fonts.mono,
    fontSize: 12,
    lineHeight: 18,
    color: theme.colors.text,
  },
  plainLine: {
    fontSize: 14,
    lineHeight: 22,
    color: theme.colors.text,
  },
});
