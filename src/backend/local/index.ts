import { toByteArray } from "base64-js";
import { AppState } from "react-native";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import {
  generateText,
  stepCountIs,
  streamText,
  type ModelMessage,
  type UserContent,
} from "ai";
import {
  getInfoAsync,
  makeDirectoryAsync,
  readAsStringAsync,
  readDirectoryAsync,
  writeAsStringAsync,
} from "../../storage/synced-fs";
import type {
  AgentModelDefinition,
  BackendAgent,
  BackendAgentEntry,
  BackendAgentStreamMessage,
  BackendAgentTimeline,
  BackendAgentUpdateMessage,
  BackendAgentsResult,
  BackendAttachment,
  BackendDirectory,
  BackendFile,
  BackendPermissionRequest,
  BackendPermissionRequestMessage,
  BackendPermissionResponse,
  BackendProvidersSnapshot,
  BackendTimelineEntry,
  BackendTimelineItem,
  BackendUsage,
  BackendWorkspacesResult,
  ConnectionState,
  CreateAgentOptions,
  FetchAgentTimelineOptions,
  FetchAgentsOptions,
  WriterBackend,
} from "../types";
import {
  ensureLocalWorkspace,
  listLocalDirectory,
  makeLocalDirectory,
  moveLocalEntry,
  trashLocalEntry,
  localRelativeCwd,
  localWorkspaceRoot,
  normalizeLocalCwd,
  readLocalFile,
  resolveLocalRelativeCwd,
  writeLocalBinary,
  writeLocalText,
} from "./files";
import { readLocalInstructions } from "./instructions";
import {
  appendMemoryAt,
  readLocalGlobalMemory,
  readLocalMemory,
  readMemoryInjectionAt,
} from "./memory";
import { appDataRoot, appSessionsRoot } from "../../storage/app-paths";
import { usePreferencesStore } from "../../stores/preferences-store";
import { resolveLocalProviderProfile } from "./profiles";
import { resolveLocalProviderPreset } from "./presets";
import { anthropicBaseUrl, isClaudeModel, isDirectDeepSeekBase } from "./anthropic";
import { createLocalTools } from "./tools";
import {
  DEFAULT_SOUL,
  loadPersonalPolicy,
  readPersonalSoul,
  readSoulAt,
  recordPersonalAudit,
} from "./personal";
import { evaluatePolicy, type PolicyAuditEntry } from "../../orchestrator/index";
import { listFolios } from "../../folio/folio-repo";
import { FOLIO_CREATION_GUIDE } from "../../folio/folio-guide";
import { createLocalFolioContext } from "./folio-fs";

export { localHarnessPersonalRoot } from "./personal";

export interface LocalProviderOptions {
  apiKey: string;
  /** Endpoint for this key: OpenAI-compatible, or Messages when format says so. */
  baseUrl?: string;
  label?: string;
  preset?: string;
  format?: "auto" | "openai" | "anthropic";
}

export interface LocalHarnessOptions {
  providers?: LocalProviderOptions[];
  searchApiKey?: string;
  /** Orchestration tools injected by the embedded clacko core host. */
  orchestrationTools?: (
    sessionId: string,
    kind: "personal" | "workspace",
    authorize: (action: string, detail?: string) => Promise<string | null>,
  ) => Record<string, unknown>;
  /** Resolve a bot's editable SOUL.md and MEMORY.md files. */
  botFiles?: (botId?: string) => {
    soul: string;
    memory: string;
    label?: string;
    name?: string;
  };
}

interface LocalSession {
  agent: BackendAgent;
  systemPrompt: string;
  messages: ModelMessage[];
  /** Send time of each message (epoch ms, 0 when unknown), parallel to `messages`. */
  messageTimes: number[];
  entries: BackendTimelineEntry[];
  epoch: string;
  seq: number;
  controller: AbortController | null;
  /** Running summary of the turns that fell out of the context window. */
  summary?: { through: number; text: string };
}

interface PersistedLocalSession {
  version: 1;
  agent: BackendAgent;
  systemPrompt: string;
  messages: ModelMessage[];
  messageTimes?: number[];
  entries: BackendTimelineEntry[];
  epoch: string;
  seq: number;
  summary?: { through: number; text: string };
}

// The transcript may be very long; only a recent slice is sent to the model.
// The full history stays in the session for the UI.
const MODEL_CONTEXT_MAX_MESSAGES = 80;
// A character cap assumed Latin text, where four characters is roughly one
// token. Chinese is closer to one token per character, so a 220k-character
// window could exceed a 128k context. Budget in estimated tokens instead and
// leave room for the answer.
const MODEL_CONTEXT_MAX_TOKENS = 96_000;
const TOKENS_PER_IMAGE = 1_600;

// When the app last left the foreground. A run that fails after this moment
// was cut by the system going to the background, not by the provider rejecting
// the request, so it should read as an interruption with a retry rather than as
// a red failure.
let leftForegroundAt = 0;
AppState.addEventListener("change", (state) => {
  if (state !== "active") leftForegroundAt = Date.now();
});

// Transport failures can also happen without the app ever backgrounding (a
// dropped Wi-Fi handoff, a gateway reset). They are still retryable and worth
// the same calm notice.
const TRANSPORT_INTERRUPTION =
  /network connection was lost|network request failed|connection (?:was )?(?:lost|reset|closed)|fetch failed|socket|stream (?:ended|closed|aborted)|timed? out/i;

function interruptedDuringRun(message: string, startedAt: number): boolean {
  if (leftForegroundAt >= startedAt) return true;
  return TRANSPORT_INTERRUPTION.test(message);
}

// Images are the only attachment a model can read directly; anything else is
// named in the text so the agent can open it with the file tools.
const MAX_IMAGES = 4;
const MAX_IMAGE_BASE64 = 6_000_000;

function imageAttachments(attachments?: BackendAttachment[]): BackendAttachment[] {
  if (!attachments?.length) return [];
  return attachments
    .filter((item) => item.mime.startsWith("image/") && item.base64.length <= MAX_IMAGE_BASE64)
    .slice(0, MAX_IMAGES);
}

function imageDataUri(image: BackendAttachment): string {
  return `data:${image.mime};base64,${image.base64}`;
}

/**
 * Images stay inline as content parts. Anything else is written into the
 * workspace, because the model can only reach a file that exists there.
 */
async function stageAttachments(
  session: LocalSession,
  attachments?: BackendAttachment[],
): Promise<{ images: BackendAttachment[]; paths: string[] }> {
  if (!attachments?.length) return { images: [], paths: [] };
  const images = imageAttachments(attachments);
  const others = attachments.filter((item) => !images.includes(item));
  const cwd = normalizeLocalCwd(session.agent.cwd);
  const paths: string[] = [];
  for (const item of others) {
    const safe = item.name.replace(/[/\\:]/g, "_").slice(0, 80) || "attachment";
    const path = `attachments/${Date.now()}-${safe}`;
    try {
      await writeLocalBinary(cwd, path, toByteArray(item.base64));
      paths.push(path);
    } catch (error) {
      console.log("[local] attachment failed", { name: item.name, error: String(error) });
    }
  }
  return { images, paths };
}

function userContent(
  text: string,
  images: BackendAttachment[],
  paths: string[] = [],
): UserContent {
  const note = paths.length > 0
    ? `${text}\n\n(Attached files, saved in the workspace: ${paths.join(", ")})`
    : text;
  if (images.length === 0) return note;
  return [
    { type: "text" as const, text: note },
    ...images.map((image) => ({
      type: "image" as const,
      image: imageDataUri(image),
      mediaType: image.mime,
    })),
  ];
}

/**
 * Rough token estimate without shipping a tokenizer: CJK characters are about
 * one token each, everything else about four per token. Images are counted at a
 * flat rate because their payload never needs to be measured byte by byte.
 */
function estimateTokens(value: string): number {
  let wide = 0;
  let narrow = 0;
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    const isWide =
      (code >= 0x2e80 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xff00 && code <= 0xffef);
    if (isWide) wide += 1;
    else narrow += 1;
  }
  return Math.ceil(wide + narrow / 4);
}

function estimateMessageTokens(message: ModelMessage): number {
  if (typeof message.content === "string") return estimateTokens(message.content);
  let total = 0;
  for (const part of message.content) {
    if (part.type === "text") total += estimateTokens(part.text);
    else if (part.type === "image") total += TOKENS_PER_IMAGE;
    else if (part.type === "tool-result") total += estimateTokens(JSON.stringify(part.output ?? ""));
    else total += estimateTokens(JSON.stringify(part));
  }
  return total;
}

/** Tool output is the bulkiest and least useful part of an old turn. */
function stubbedMessage(message: ModelMessage, note: string): ModelMessage {
  if (typeof message.content === "string") return message;
  if (!message.content.some((part) => part.type === "tool-result")) return message;
  return {
    ...message,
    content: message.content.map((part) =>
      part.type === "tool-result"
        ? { ...part, output: { type: "text" as const, value: note } }
        : part,
    ),
  } as ModelMessage;
}

/**
 * The window sent to the model. When it starts trimming, the first user turn is
 * reported back so the caller can restate the brief: dropping it silently made
 * long sessions behave as if the original task had never been given.
 */
function recentMessages(messages: ModelMessage[]): {
  messages: ModelMessage[];
  omitted: number;
  opening: string | null;
} {
  const opening = (() => {
    const first = messages.find((message) => message.role === "user");
    if (!first) return null;
    const text = typeof first.content === "string"
      ? first.content
      : first.content
          .filter((part): part is { type: "text"; text: string } => part.type === "text")
          .map((part) => part.text)
          .join(" ");
    return text.trim().slice(0, 2_000) || null;
  })();

  const total = messages.reduce((sum, message) => sum + estimateMessageTokens(message), 0);
  if (messages.length <= MODEL_CONTEXT_MAX_MESSAGES && total <= MODEL_CONTEXT_MAX_TOKENS) {
    return { messages, omitted: 0, opening };
  }

  // Walk back from the newest message until the cap is reached, then move the
  // start back to the user turn that owns the oldest kept message. It must go
  // backwards: walking forward to the *next* user turn skips the assistant
  // reply the user is answering, so a bare follow-up like "put it in the
  // workspace" arrives with nothing to refer to. Long, tool-heavy turns hit
  // this first because their tool output is what exhausts the budget.
  let start = messages.length;
  let kept = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    const size = estimateMessageTokens(message);
    if (messages.length - index > 1 && (kept + size > MODEL_CONTEXT_MAX_TOKENS || messages.length - index > MODEL_CONTEXT_MAX_MESSAGES)) {
      break;
    }
    kept += size;
    start = index;
  }
  while (start > 0 && messages[start]?.role !== "user") start -= 1;
  // The oldest kept message is a user turn; keep the assistant message that
  // prompted it as well, so a bare reply like "the latter" still has the
  // question it answers instead of losing it to the trim boundary.
  if (
    start > 0 &&
    messages[start]?.role === "user" &&
    messages[start - 1]?.role === "assistant"
  ) {
    start -= 1;
  }

  let window = messages.slice(start);
  let budget = window.reduce((sum, message) => sum + estimateMessageTokens(message), 0);

  // Still over budget (one huge user turn, or a giant tool result): drop the
  // oldest tool output first, keeping the conversation itself intact.
  if (budget > MODEL_CONTEXT_MAX_TOKENS) {
    const stub = "[earlier tool output omitted to save context]";
    for (let index = 0; index < window.length && budget > MODEL_CONTEXT_MAX_TOKENS; index += 1) {
      const next = stubbedMessage(window[index]!, stub);
      if (next === window[index]) continue;
      budget -= estimateMessageTokens(window[index]!) - estimateMessageTokens(next);
      window[index] = next;
    }
  }

  return { messages: window, omitted: start, opening };
}

/**
 * Some Anthropic-compatible providers stream thinking without a signature but
 * still demand the block back on the next step. The SDK only replays a
 * reasoning part that carries `providerOptions.anthropic.signature`, so an
 * empty one is attached when the provider left it out. Real Anthropic always
 * signs its thinking, so those blocks are sent untouched.
 */
function withThinkingSignatures(messages: ModelMessage[]): ModelMessage[] {
  let changed = false;
  const next = messages.map((message) => {
    if (message.role !== "assistant" || !Array.isArray(message.content)) return message;
    let touched = false;
    const content = message.content.map((part) => {
      if (part.type !== "reasoning") return part;
      const existing = part.providerOptions?.anthropic as { signature?: unknown } | undefined;
      if (existing?.signature != null) return part;
      touched = true;
      return {
        ...part,
        providerOptions: { ...part.providerOptions, anthropic: { ...existing, signature: "" } },
      };
    });
    if (!touched) return message;
    changed = true;
    return { ...message, content };
  });
  return changed ? next : messages;
}

type ModelProtocol = "chat-completions" | "responses" | "messages";

interface RawModelEntry {
  id?: string;
  recommended_api?: string;
  api?: Partial<Record<ModelProtocol, {
    base_url?: string;
    capabilities?: { tools?: { search?: boolean } };
  }>>;
  limit?: {
    context?: number;
    output?: number;
  };
  capabilities?: {
    reasoning?: {
      supported?: boolean;
      toggle?: boolean;
      effort?: string[];
    };
  };
}

/** Thinking controls advertised by a model entry. */
function readReasoning(entry: RawModelEntry): AgentModelDefinition["reasoning"] {
  const reasoning = entry.capabilities?.reasoning;
  if (reasoning?.supported) {
    return {
      supported: true,
      toggle: reasoning.toggle !== false,
      efforts: reasoning.effort ?? [],
    };
  }
  // DeepSeek's OpenAI-shaped model list carries no capability metadata, but its
  // Anthropic endpoint accepts thinking for these ids.
  if (/^deepseek[-.]/i.test(entry.id?.trim() ?? "")) {
    return { supported: true, toggle: true, efforts: [] };
  }
  return undefined;
}

/** Read the native protocol and hosted-search capability from a model entry. */
function readModelRoute(entry: RawModelEntry): {
  protocol: ModelProtocol;
  apiBaseUrl?: string;
  supportsSearch: boolean;
} {
  const api = entry.api ?? {};
  const available = (["messages", "responses", "chat-completions"] as const)
    .filter((protocol) => api[protocol]);
  const recommended = entry.recommended_api;
  const protocol = recommended && api[recommended as ModelProtocol]
    ? recommended as ModelProtocol
    : available[0] ?? "chat-completions";
  const info = api[protocol];
  return {
    protocol,
    apiBaseUrl: typeof info?.base_url === "string" ? info.base_url : undefined,
    supportsSearch: info?.capabilities?.tools?.search === true,
  };
}
const MAX_STEPS = 16;

const SYSTEM_PROMPT = `You are a writing and coding assistant inside Clacko, a local workspace on the user's device.

Work in the local workspace with the tools you have:
- read_file, write_file, edit_file, move_file, copy_file, list_directory, grep
- ask_user when a choice is the reader's to make: it shows them a question and waits
- remember for durable memory
- web_search and fetch_url for current facts and references

Rules:
- Read a file before editing it.
- Prefer edit_file for surgical changes and write_file for new or fully rewritten files.
- Paths are relative to the workspace root.
- When you use web_search, cite the source URLs in your answer.
- Keep edits focused; do not rewrite unrelated text.
- If a tool fails, explain the failure and continue with the information you have.
- Use remember for stable preferences, decisions and facts worth carrying into later sessions.`;

function now(): string {
  return new Date().toISOString();
}

/**
 * The model has no clock of its own, so "today" must come from the prompt.
 * Called per turn, so a session left open overnight sees the new date.
 */
export function currentDateNote(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const weekday = new Intl.DateTimeFormat("en-US", { weekday: "long" }).format(date);
  const month = new Intl.DateTimeFormat("en-US", { month: "long" }).format(date);
  const iso = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return `Today is ${weekday}, ${date.getDate()} ${month} ${date.getFullYear()} (${iso}). Local time is ${time}${zone ? ` (${zone})` : ""}.`;
}

function utcOffset(date: Date): string {
  const minutes = -date.getTimezoneOffset();
  const sign = minutes >= 0 ? "+" : "-";
  const absolute = Math.abs(minutes);
  const hours = Math.floor(absolute / 60);
  const rest = absolute % 60;
  return `UTC${sign}${hours}${rest ? `:${String(rest).padStart(2, "0")}` : ""}`;
}

/** Short send-time stamp shown to the model in front of each user turn. */
function messageTimestamp(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, "0");
  const iso = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return `${iso} ${time} ${utcOffset(date)}`;
}

/**
 * The system prompt says what today is, but historical turns arrive without
 * dates. A session left open for days otherwise reads every earlier message as
 * "today"; stamp each user turn with the time it was actually sent. Old prefixes
 * stay byte-identical between turns, so provider prompt caches still hit.
 */
function withMessageTimes(messages: ModelMessage[], times: number[]): ModelMessage[] {
  return messages.map((message, index) => {
    const time = times[index];
    if (message.role !== "user" || !time) return message;
    const stamp = `[${messageTimestamp(time)}]`;
    if (typeof message.content === "string") {
      return { ...message, content: `${stamp}\n${message.content}` };
    }
    const content = message.content.slice();
    const textIndex = content.findIndex((part) => part.type === "text");
    if (textIndex === -1) {
      content.unshift({ type: "text" as const, text: stamp });
    } else {
      const part = content[textIndex]!;
      if (part.type !== "text") return message;
      content[textIndex] = { ...part, text: `${stamp}\n${part.text}` };
    }
    return { ...message, content };
  });
}

/**
 * Sessions saved before message times were stored can still recover them from
 * the timeline entries; match the newest user messages so capped transcripts
 * line up with the surviving history.
 */
function backfillMessageTimes(
  messages: ModelMessage[],
  entries: BackendTimelineEntry[],
): number[] {
  const userTimes = entries
    .filter((entry) => entry.item.type === "user_message" && !entry.item.questionAnswer)
    .map((entry) => Date.parse(entry.timestamp))
    .filter((time) => Number.isFinite(time));
  const userIndexes = messages
    .map((message, index) => (message.role === "user" ? index : -1))
    .filter((index) => index >= 0);
  const times = messages.map(() => 0);
  if (userTimes.length === 0 || userIndexes.length === 0) return times;
  const matched = Math.min(userTimes.length, userIndexes.length);
  const timeOffset = userTimes.length - matched;
  const indexOffset = userIndexes.length - matched;
  for (let i = 0; i < matched; i += 1) {
    times[userIndexes[indexOffset + i]!] = userTimes[timeOffset + i]!;
  }
  // Assistant and tool messages share the send time of the user turn they answer.
  let current = 0;
  return times.map((time) => {
    if (time > 0) {
      current = time;
      return time;
    }
    return current;
  });
}

function uniqueId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function toolDetail(input: unknown): string | undefined {
  if (!input || typeof input !== "object") return undefined;
  const record = input as Record<string, unknown>;
  for (const key of ["command", "cmd", "path", "filePath", "file", "pattern", "query", "url", "description"]) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function usageFrom(total: {
  inputTokens?: number;
  outputTokens?: number;
  inputTokenDetails?: { cacheReadTokens?: number };
} | undefined): BackendUsage | undefined {
  // A stream cut off before the finish part can report no usage at all.
  if (!total) return undefined;
  if (total.inputTokens === undefined && total.outputTokens === undefined) return undefined;
  return {
    inputTokens: total.inputTokens,
    outputTokens: total.outputTokens,
    cachedTokens: total.inputTokenDetails?.cacheReadTokens,
  };
}

/**
 * Local turns report their own usage; the session row needs the running total so
 * the catalog and the local token ledger see a cumulative figure.
 */
function addUsage(current: BackendUsage | undefined, next: BackendUsage): BackendUsage {
  return {
    inputTokens: (current?.inputTokens ?? 0) + (next.inputTokens ?? 0),
    outputTokens: (current?.outputTokens ?? 0) + (next.outputTokens ?? 0),
    cachedTokens: (current?.cachedTokens ?? 0) + (next.cachedTokens ?? 0),
    reasoningTokens: (current?.reasoningTokens ?? 0) + (next.reasoningTokens ?? 0),
  };
}

/** Rebuild a readable transcript from the model history when entries were truncated. */
function entriesFromMessages(messages: ModelMessage[]): BackendTimelineEntry[] {
  const entries: BackendTimelineEntry[] = [];
  const timestamp = new Date().toISOString();
  let seq = 0;
  const push = (item: BackendTimelineItem) => {
    seq += 1;
    entries.push({
      item,
      timestamp,
      seqStart: seq,
      seqEnd: seq,
      sourceSeqRanges: [{ startSeq: seq, endSeq: seq }],
    });
  };
  for (const message of messages) {
    const parts = Array.isArray(message.content)
      ? message.content as Array<Record<string, unknown>>
      : [];
    if (message.role === "user") {
      const text = typeof message.content === "string"
        ? message.content
        : parts.filter((part) => part.type === "text")
            .map((part) => String(part.text ?? ""))
            .join("");
      const images = parts
        .filter((part) => part.type === "image" && typeof part.image === "string" && part.image.length > 0)
        .map((part) => String(part.image));
      if (text.trim() || images.length > 0) {
        push({
          type: "user_message",
          text,
          ...(images.length > 0 ? { images } : {}),
        });
      }
    } else if (message.role === "assistant") {
      for (const part of parts) {
        if (part.type === "reasoning" && typeof part.text === "string" && part.text) {
          push({ type: "reasoning", text: part.text });
        } else if (part.type === "text" && typeof part.text === "string" && part.text) {
          push({ type: "assistant_message", text: part.text });
        } else if (part.type === "tool-call" && typeof part.toolName === "string") {
          push({
            type: "tool_call",
            callId: typeof part.toolCallId === "string" ? part.toolCallId : undefined,
            name: part.toolName,
            status: "running",
            input: part.input,
            detail: toolDetail(part.input),
          });
        }
      }
    } else if (message.role === "tool") {
      for (const part of parts) {
        if (part.type === "tool-result" && typeof part.toolName === "string") {
          push({
            type: "tool_call",
            callId: typeof part.toolCallId === "string" ? part.toolCallId : undefined,
            name: part.toolName,
            status: "completed",
            input: part.input,
            detail: toolDetail(part.input),
          });
        }
      }
    }
  }
  return entries;
}

function modelMessageText(message: ModelMessage): string {
  if (typeof message.content === "string") return message.content;
  return message.content
    .filter((part): part is { type: "text"; text: string } => part.type === "text")
    .map((part) => part.text)
    .join("\n");
}

/**
 * The visible transcript is streamed live, but model history is only appended
 * from `responseMessages` at the end of a turn. If a stream errors, is stopped,
 * or the app dies mid-save, the UI can show an assistant reply that is missing
 * from `messages`. Re-attach that trailing reply from the timeline so the next
 * turn still sees what the user is answering.
 */
function repairMissingAssistantTail(
  messages: ModelMessage[],
  messageTimes: number[],
  entries: BackendTimelineEntry[],
): boolean {
  let lastUserEntryIndex = -1;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const item = entries[index]?.item;
    if (item?.type === "user_message" && !item.questionAnswer && item.text.trim()) {
      lastUserEntryIndex = index;
      break;
    }
  }
  if (lastUserEntryIndex < 0) return false;
  const assistantEntries = entries
    .slice(lastUserEntryIndex + 1)
    .filter((entry) => entry.item.type === "assistant_message" && entry.item.text.trim());
  if (assistantEntries.length === 0) return false;
  const lastText = assistantEntries[assistantEntries.length - 1]!.item;
  if (lastText.type !== "assistant_message") return false;
  const expected = lastText.text.trim();
  if (!expected) return false;

  let lastUserMessageIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") {
      lastUserMessageIndex = index;
      break;
    }
  }
  const assistantText = messages
    .slice(lastUserMessageIndex + 1)
    .filter((message) => message.role === "assistant")
    .map(modelMessageText)
    .join("\n")
    .trim();
  if (assistantText && (assistantText.includes(expected) || expected.includes(assistantText))) {
    return false;
  }
  const content = assistantText
    ? expected
    : assistantEntries
        .map((entry) =>
          entry.item.type === "assistant_message" ? entry.item.text.trim() : "",
        )
        .filter(Boolean)
        .join("\n\n");
  if (!content) return false;
  messages.push({ role: "assistant", content });
  const lastEntry = assistantEntries[assistantEntries.length - 1]!;
  const time = Date.parse(lastEntry.timestamp);
  messageTimes.push(Number.isFinite(time) ? time : Date.now());
  return true;
}

/**
 * Persisted transcripts saved before images joined the timeline still carry
 * them inside the model history. Copy those back onto the matching user rows
 * so an existing conversation shows its pictures again.
 */
function withImagesFromHistory(
  entries: BackendTimelineEntry[],
  rebuilt: BackendTimelineEntry[],
): BackendTimelineEntry[] {
  const historyUsers = rebuilt.filter(
    (entry): entry is BackendTimelineEntry & { item: Extract<BackendTimelineItem, { type: "user_message" }> } =>
      entry.item.type === "user_message",
  );
  if (!historyUsers.some((entry) => entry.item.images?.length)) return entries;
  const next = entries.slice();
  let sourceIndex = historyUsers.length - 1;
  for (let index = next.length - 1; index >= 0 && sourceIndex >= 0; index -= 1) {
    const entry = next[index]!;
    if (entry.item.type !== "user_message" || entry.item.questionAnswer) continue;
    const source = historyUsers[sourceIndex];
    sourceIndex -= 1;
    if (!source?.item.images?.length) continue;
    if (entry.item.images?.length || source.item.text !== entry.item.text) continue;
    next[index] = {
      ...entry,
      item: { ...entry.item, images: source.item.images },
    };
  }
  return next;
}

/** Fold legacy per-delta entries into one entry per streamed message. */
function coalesceTimelineEntries(entries: BackendTimelineEntry[]): BackendTimelineEntry[] {
  const out: BackendTimelineEntry[] = [];
  for (const entry of entries) {
    const last = out[out.length - 1];
    const item = entry.item;
    const sameAssistant = last &&
      item.type === "assistant_message" &&
      last.item.type === "assistant_message" &&
      !item.replace &&
      !last.item.replace &&
      item.messageId !== undefined &&
      item.messageId === last.item.messageId;
    const sameReasoning = last && item.type === "reasoning" && last.item.type === "reasoning";
    if (sameAssistant && last && last.item.type === "assistant_message") {
      last.item = { ...last.item, text: last.item.text + item.text };
      last.timestamp = entry.timestamp;
      last.seqEnd = entry.seqEnd;
      last.sourceSeqRanges = [{ startSeq: last.seqStart, endSeq: entry.seqEnd }];
    } else if (sameReasoning && last && last.item.type === "reasoning") {
      last.item = { ...last.item, text: last.item.text + item.text };
      last.timestamp = entry.timestamp;
      last.seqEnd = entry.seqEnd;
      last.sourceSeqRanges = [{ startSeq: last.seqStart, endSeq: entry.seqEnd }];
    } else {
      out.push({ ...entry });
    }
  }
  return out;
}

export interface LocalHarnessBackend extends WriterBackend {
  /**
   * Swap keys, endpoints and the search key on a live backend. Sessions are
   * keyed by provider id and live in this instance, so they survive the swap;
   * only the model catalog for a changed endpoint is refetched.
   */
  reconfigure(options: LocalHarnessOptions): void;
  /** Write every pending session file now. */
  flush(): Promise<void>;
}

/**
 * Prompt section for local Folios. A Folio is a standalone artifact under
 * Documents/Folios/<id>/ with its own page, items and SKILL.md; it is not tied
 * to any bot, and any local agent can operate it through the folio_items tool.
 */
async function readFoliosNote(): Promise<string> {
  const folios = await listFolios(createLocalFolioContext()).catch(() => []);
  const list = folios.length
    ? folios.map((folio) => `- ${folio.id}: ${folio.name} (Documents/Folios/${folio.id}/)`).join("\n")
    : "- none yet";
  return [
    "# Folios",
    "Folios are standalone local artifacts in Documents/Folios/<id>/: a page in preview/, its own items.json, folio.json manifest, and SKILL.md. They do not belong to any bot; any bot can work on any Folio when the user asks, and archiving or renaming a bot never touches them.",
    "To read or change a Folio's data, use the folio_items tool with the Folio id; do not edit items.json directly. Read Documents/Folios/<id>/SKILL.md first for that Folio's item fields and rules. Only change a Folio's page files when the user asks to change how it works.",
    `Existing Folios:\n${list}`,
    "",
    FOLIO_CREATION_GUIDE,
  ].join("\n");
}

export function createLocalHarnessBackend(options: LocalHarnessOptions): LocalHarnessBackend {
  const orchestrationTools = options.orchestrationTools;
  const botFiles = options.botFiles;
  let state: ConnectionState = { status: "idle" };
  let root = "";
  let closed = false;
  const providerModelCache = new Map<string, { at: number; models: AgentModelDefinition[] }>();
  const sessions = new Map<string, LocalSession>();
  const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const sessionDirectory = () => appSessionsRoot();
  const sessionFile = (agentId: string) => `${sessionDirectory()}/${agentId}.json`;

  const persistSession = async (session: LocalSession): Promise<void> => {
    if (!root) return;
    try {
      const directory = sessionDirectory();
      const info = await getInfoAsync(directory);
      if (!info.exists) await makeDirectoryAsync(directory, { intermediates: true });
      const payload: PersistedLocalSession = {
        version: 1,
        // Persist the workspace location relative to Documents so the file stays
        // portable if the app container moves.
        agent: { ...session.agent, cwd: localRelativeCwd(session.agent.cwd) },
        systemPrompt: session.systemPrompt,
        messages: session.messages,
        messageTimes: session.messageTimes,
        entries: session.entries,
        epoch: session.epoch,
        seq: session.seq,
        ...(session.summary ? { summary: session.summary } : {}),
      };
      await writeAsStringAsync(sessionFile(session.agent.id), JSON.stringify(payload));
    } catch {
      // Session persistence is best-effort; the live session stays usable.
    }
  };

  const scheduleSave = (session: LocalSession): void => {
    if (!root) return;
    const existing = saveTimers.get(session.agent.id);
    if (existing) clearTimeout(existing);
    saveTimers.set(session.agent.id, setTimeout(() => {
      saveTimers.delete(session.agent.id);
      void persistSession(session);
    }, 500));
  };

  const flushOnBackground = AppState.addEventListener("change", (state) => {
    if (state === "active") return;
    for (const session of sessions.values()) void persistSession(session);
  });

  const lastUserText = (entries: BackendTimelineEntry[]): string | undefined => {
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const item = entries[index]?.item;
      if (item?.type === "user_message" && !item.questionAnswer && item.text.trim()) return item.text;
    }
    return undefined;
  };

  const userMessageText = (message: ModelMessage): string => {
    if (typeof message.content === "string") return message.content.trim();
    return message.content
      .filter((part): part is { type: "text"; text: string } => part.type === "text")
      .map((part) => part.text)
      .join("\n")
      .trim();
  };

  const loadPersistedSessions = async (): Promise<void> => {
    if (!root) return;
    const directory = sessionDirectory();
    const info = await getInfoAsync(directory).catch(() => ({ exists: false } as const));
    if (!info.exists) return;
    const names = await readDirectoryAsync(directory).catch(() => []);
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      try {
        const raw = await readAsStringAsync(`${directory}/${name}`);
        const parsed = JSON.parse(raw) as Partial<PersistedLocalSession>;
        if (parsed.version !== 1 || !parsed.agent?.id || !Array.isArray(parsed.entries)) continue;
        if (sessions.has(parsed.agent.id)) continue;
        // Sessions saved before multi-key local support carry the old "local"
        // provider id; point them at the first configured provider.
        const providerId = providers.some((entry) => entry.id === parsed.agent!.provider)
          ? parsed.agent.provider
          : providers[0]?.id ?? "local-0";
        const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
        const storedEntries = coalesceTimelineEntries(parsed.entries);
        const messageTimes =
          Array.isArray(parsed.messageTimes) && parsed.messageTimes.length === messages.length
            ? parsed.messageTimes.map((time) => (typeof time === "number" && time > 0 ? time : 0))
            : backfillMessageTimes(messages, storedEntries);
        const rebuilt = entriesFromMessages(messages);
        const userMessages = (list: BackendTimelineEntry[]) =>
          list.filter((entry) => entry.item.type === "user_message").length;
        // The UI entries used to be capped while the model history was not.
        // If the model remembers more turns than the transcript shows,
        // rebuild the transcript from the history so nothing stays missing.
        const finalEntries = rebuilt.length > 0 && userMessages(rebuilt) > userMessages(storedEntries)
          ? rebuilt
          : withImagesFromHistory(storedEntries, rebuilt);
        const repaired = repairMissingAssistantTail(messages, messageTimes, finalEntries);
        sessions.set(parsed.agent.id, {
          agent: {
            ...parsed.agent,
            // Local has one assistant now: legacy workspace sessions become
            // personal conversations over the same sandbox.
            kind: "personal",
            cwd: root,
            provider: providerId,
            status: parsed.agent.status === "running" ? "idle" : parsed.agent.status,
          },
          systemPrompt: DEFAULT_SOUL,
          messages,
          messageTimes,
          ...(parsed.summary && typeof parsed.summary.text === "string"
            ? { summary: parsed.summary }
            : {}),
          entries: finalEntries,
          epoch: parsed.epoch || uniqueId("local-epoch"),
          seq: typeof parsed.seq === "number" ? parsed.seq : parsed.entries.length,
          controller: null,
        });
        if (repaired) scheduleSave(sessions.get(parsed.agent.id)!);

        // A session that was still running when the process went away cannot
        // resume: its request died with the app. Leave a calm, retryable note
        // at the end of the transcript instead of a dangling streaming turn.
        if (parsed.agent.status === "running") {
          const restored = sessions.get(parsed.agent.id)!;
          const lastItem = restored.entries[restored.entries.length - 1]?.item;
          if (!(lastItem?.type === "error" && lastItem.interrupted)) {
            const retryText = lastUserText(restored.entries);
            const seq = restored.seq + 1;
            restored.seq = seq;
            restored.entries.push({
              item: {
                type: "error",
                message: "The last turn was interrupted before it finished.",
                interrupted: true,
                ...(retryText ? { retryText } : {}),
              },
              timestamp: now(),
              seqStart: seq,
              seqEnd: seq,
              sourceSeqRanges: [{ startSeq: seq, endSeq: seq }],
            });
          }
          scheduleSave(restored);
        }

      } catch {
        // Ignore a corrupt/partial session file.
      }
    }
    console.log("[local] sessions restored", { count: sessions.size });
  };

  const statusListeners = new Set<(state: ConnectionState) => void>();
  const streamListeners = new Set<(message: BackendAgentStreamMessage) => void>();
  const updateListeners = new Set<(message: BackendAgentUpdateMessage) => void>();
  const permissionListeners = new Set<(message: BackendPermissionRequestMessage) => void>();
  // Questions the agent is waiting on, keyed by request id.
  const pendingQuestions = new Map<
    string,
    { resolve: (answer: string | null) => void; labels: Map<string, string>; session: LocalSession }
  >();

  const publishStatus = (next: ConnectionState) => {
    state = next;
    for (const listener of statusListeners) {
      try { listener(next); } catch { /* isolated */ }
    }
  };

  const publishAgent = (session: LocalSession) => {
    scheduleSave(session);
    for (const listener of updateListeners) {
      try { listener({ agentId: session.agent.id, agent: session.agent }); } catch { /* isolated */ }
    }
  };

  const emit = (session: LocalSession, item: BackendTimelineItem) => {
    session.seq += 1;
    const seq = session.seq;
    // Streaming text and reasoning arrive as one item per delta. Storing every
    // delta as its own entry filled the 800-entry cap within a few replies and
    // evicted older messages, which looked like history being wiped. Merge
    // consecutive deltas of the same kind into one entry; listeners still
    // receive the individual delta for live rendering.
    const last = session.entries[session.entries.length - 1];
    const mergeable =
      last !== undefined &&
      ((item.type === "assistant_message" &&
        last.item.type === "assistant_message" &&
        !item.replace &&
        !last.item.replace &&
        item.messageId !== undefined &&
        item.messageId === last.item.messageId) ||
        (item.type === "reasoning" && last.item.type === "reasoning"));
    if (mergeable && last) {
      if (item.type === "assistant_message" && last.item.type === "assistant_message") {
        last.item = { ...last.item, text: last.item.text + item.text };
      } else if (item.type === "reasoning" && last.item.type === "reasoning") {
        last.item = { ...last.item, text: last.item.text + item.text };
      }
      last.timestamp = now();
      last.seqEnd = seq;
      last.sourceSeqRanges = [{ startSeq: last.seqStart, endSeq: seq }];
    } else {
      session.entries.push({
        item,
        timestamp: now(),
        seqStart: seq,
        seqEnd: seq,
        sourceSeqRanges: [{ startSeq: seq, endSeq: seq }],
      });
    }
    scheduleSave(session);
    for (const listener of streamListeners) {
      try {
        listener({
          agentId: session.agent.id,
          event: { type: "timeline", item },
          seq,
          epoch: session.epoch,
        });
      } catch { /* isolated */ }
    }
  };

  const emitEvent = (session: LocalSession, event: BackendAgentStreamMessage["event"]) => {
    for (const listener of streamListeners) {
      try {
        listener({ agentId: session.agent.id, event, seq: session.seq, epoch: session.epoch });
      } catch { /* isolated */ }
    }
  };

  /** Apply personal policy to a mutating file action; returns a refusal or null. */
  const authorizePersonalAction = async (
    session: LocalSession,
    action: string,
    detail?: string,
  ): Promise<string | null> => {
    const document = await loadPersonalPolicy().catch(() => ({ default: "ask" as const, rules: [] }));
    if (!document) return null;
    const verdict = evaluatePolicy(document, { action, cwd: root });
    const baseAudit: Omit<PolicyAuditEntry, "outcome" | "approvedBy"> = {
      timestamp: now(),
      action,
      decision: verdict.decision,
      rule: verdict.rule,
      ...(verdict.note ? { note: verdict.note } : {}),
      ...(detail ? { detail } : {}),
      ...(root ? { cwd: root } : {}),
      callerId: session.agent.id,
      callerAgentId: session.agent.id,
    };
    const describe = () =>
      `${action}${detail ? ` (${detail})` : ""} — rule ${verdict.rule}${verdict.note ? `: ${verdict.note}` : ""}`;
    if (verdict.decision === "deny") {
      recordPersonalAudit({ ...baseAudit, approvedBy: "policy", outcome: "denied" });
      return `Policy denied ${describe()}. Do not try to work around this; tell the user what was blocked.`;
    }
    if (verdict.decision === "allow") {
      recordPersonalAudit({ ...baseAudit, approvedBy: "policy", outcome: "allowed" });
      return null;
    }
    const requestId = uniqueId("policy");
    const request: BackendPermissionRequest = {
      id: requestId,
      kind: "other",
      name: "policy",
      source: "policy",
      title: `Allow ${action}?`,
      description: [
        ...(detail ? [`Target: ${detail}`] : []),
        `Rule: ${verdict.rule}${verdict.note ? ` — ${verdict.note}` : ""}`,
      ].join("\n"),
      actions: [
        { id: "allow", label: "Allow", behavior: "allow" },
        { id: "deny", label: "Deny", behavior: "deny" },
      ],
    };
    const answer = await new Promise<string | null>((resolve) => {
      pendingQuestions.set(requestId, {
        resolve,
        labels: new Map([["allow", "allow"], ["deny", "deny"]]),
        session,
      });
      setTimeout(() => {
        if (pendingQuestions.delete(requestId)) resolve(null);
      }, 5 * 60_000);
      emitEvent(session, { type: "permission_requested", request });
      for (const listener of permissionListeners) {
        listener({ agentId: session.agent.id, request });
      }
    });
    const allowed = answer === "allow";
    recordPersonalAudit({
      ...baseAudit,
      approvedBy: "user",
      outcome: allowed ? "allowed" : answer === null ? "canceled" : "denied",
    });
    return allowed ? null : `The user did not approve ${describe()}.`;
  };

  const buildProviders = (raw: LocalProviderOptions[] | undefined) => {
    const list = (raw?.length ? raw : [{ apiKey: "", baseUrl: "" }]).map((entry, index) => {
      const profile = resolveLocalProviderProfile(entry.baseUrl);
      const preset = resolveLocalProviderPreset(entry.preset, entry.baseUrl);
      return {
        id: `local-${index}`,
        apiKey: entry.apiKey,
        baseUrl: entry.baseUrl ?? "",
        profile,
        // An explicit choice wins; "auto" (and older configs) fall back to the
        // catalog, then to the endpoint's own label.
        format: entry.format ?? "auto",
        // The provider is the one picked in the API-key form's provider row;
        // never a stale stored label or a generic "Built-in" profile.
        label: preset?.label || profile.label,
      };
    });
    // Keep duplicate labels distinguishable in the provider picker.
    const seen = new Map<string, number>();
    for (const provider of list) {
      const count = (seen.get(provider.label) ?? 0) + 1;
      seen.set(provider.label, count);
      if (count > 1) provider.label = `${provider.label} ${count}`;
    }
    return list;
  };

  let providers = buildProviders(options.providers);

  let searchApiKey = options.searchApiKey;

  // Chat is available exactly when at least one enabled key group has a key.
  let apiEnabled = providers.some((provider) => Boolean(provider.apiKey.trim()));
  const providerFor = (providerId: string | null | undefined) =>
    providers.find((entry) => entry.id === providerId) ?? providers[0];
  // The list the provider returns is the only source of truth: whatever it puts
  // first is the default, and nothing is invented when the list is empty.
  const defaultModelFor = (providerId: string | null | undefined) => {
    const provider = providerFor(providerId);
    const cached = provider ? providerModelCache.get(provider.id)?.models : undefined;
    return cached?.find((entry) => entry.isDefault)?.id ?? cached?.[0]?.id ?? "";
  };

  /**
   * Keeps a stored session on a model its provider still lists. Only runs when
   * a list has been fetched, so it never overwrites a choice made offline.
   */
  const normalizeSessionModel = (session: LocalSession): void => {
    const provider = providerFor(session.agent.provider);
    const models = provider ? providerModelCache.get(provider.id)?.models : undefined;
    if (!models || models.length === 0) return;
    if (models.some((entry) => entry.id === session.agent.model)) return;
    const next = models.find((entry) => entry.isDefault)?.id ?? models[0]!.id;
    if (next !== session.agent.model) {
      session.agent.model = next;
      console.log("[local] model replaced", { agentId: session.agent.id, model: next });
    }
  };

  const loadModels = async (provider: typeof providers[number]): Promise<AgentModelDefinition[]> => {
    const cache = providerModelCache.get(provider.id);
    if (cache && Date.now() - cache.at < 60_000) return cache.models;
    // Without a key there is nothing to ask, and the picker shows no models
    // rather than a made-up one.
    if (!provider.apiKey.trim()) return [];

    // If the endpoint cannot be reached now, a previously fetched list is still
    // better than nothing; otherwise the answer is an empty list.
    const fallback = cache?.models ?? [];
    const candidates = provider.profile.modelUrls(provider.baseUrl);
    for (const url of candidates) {
      try {
        const response = await fetch(url, {
          headers: {
            Authorization: `Bearer ${provider.apiKey.trim()}`,
            ...(provider.profile.modelHeaders?.(`${provider.profile.id}-models`) ?? {}),
          },
        });
        if (!response.ok) continue;
        const payload = (await response.json()) as { data?: RawModelEntry[] };
        const byId = new Map<string, RawModelEntry>();
        for (const entry of payload.data ?? []) {
          const id = entry.id?.trim();
          if (id && !byId.has(id)) byId.set(id, entry);
        }
        const ids = [...byId.keys()].sort((a, b) => a.localeCompare(b));
        if (ids.length === 0) continue;
        const models: AgentModelDefinition[] = ids.map((id) => {
          const raw = byId.get(id)!;
          const route = readModelRoute(raw);
          const reasoning = readReasoning(raw);
          const outputLimit = raw.limit?.output;
          const maxOutputTokens =
            typeof outputLimit === "number" && Number.isFinite(outputLimit) && outputLimit > 0
              ? Math.floor(outputLimit)
              : undefined;
          // The picker only offers thinking where the run actually applies it:
          // Messages routes, plus direct DeepSeek (which we force onto Messages).
          const reasoningApplies = Boolean(reasoning) && (
            route.protocol === "messages" ||
            (isDirectDeepSeekBase(provider.baseUrl) && /^deepseek[-.]/i.test(id))
          );
          // A Messages endpoint accepts the thinking flag whether or not its
          // catalog advertises levels; without this the session panel had no
          // strength control for those models at all.
          const messagesRoute =
            route.protocol === "messages" ||
            provider.format === "anthropic" ||
            (isDirectDeepSeekBase(provider.baseUrl) && /^deepseek[-.]/i.test(id));
          const reasoningCapability = reasoningApplies && reasoning
            ? reasoning
            : messagesRoute
              ? { supported: true, toggle: true, efforts: ["low", "medium", "high", "max"] }
              : undefined;
          return {
            id,
            label: id,
            provider: provider.id,
            // The first entry of the list is the default; there is no hidden
            // preferred model behind it.
            isDefault: id === ids[0],
            ...route,
            ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
            ...(reasoningCapability ? { reasoning: reasoningCapability } : {}),
          };
        });
        providerModelCache.set(provider.id, { at: Date.now(), models });
        console.log("[local] models loaded", { profile: provider.profile.id, count: models.length, source: url });
        return models;
      } catch (error) {
        console.log("[local] models failed", {
          url,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return fallback;
  };

  const requireSession = (agentId: string): LocalSession => {
    const session = sessions.get(agentId);
    if (!session) throw new Error("This local session no longer exists.");
    return session;
  };

  const createSession = (
    cwd: string,
    model: string,
    provider = "local",
    systemPrompt = SYSTEM_PROMPT,
    kind: "personal" | "workspace" = "workspace",
    botId?: string,
  ): LocalSession => {
    const id = uniqueId("local-session");
    const timestamp = now();
    const prompt = kind === "personal" ? DEFAULT_SOUL : systemPrompt.trim() || SYSTEM_PROMPT;
    const session: LocalSession = {
      agent: {
        id,
        provider,
        cwd,
        kind,
        ...(botId ? { agentId: botId } : {}),
        model,
        status: "idle",
        title: "New session",
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      systemPrompt: prompt,
      messages: [],
      messageTimes: [],
      entries: [],
      epoch: uniqueId("local-epoch"),
      seq: 0,
      controller: null,
    };
    sessions.set(id, session);
    publishAgent(session);
    return session;
  };

  /**
   * Keeps a running summary of the turns that dropped out of the context
   * window, so a long conversation loses detail gradually instead of everything
   * before the last few messages disappearing. Re-summarised only once a handful
   * more messages have fallen out, which keeps the extra call rare.
   */
  const droppedExcerpt = (session: LocalSession, from: number, to: number, limit: number): string =>
    session.messages
      .slice(from, to)
      .map((message) => {
        const speaker = message.role === "assistant" ? "Assistant" : "User";
        const content = typeof message.content === "string"
          ? message.content
          : message.content
              .map((part) => {
                if (part.type === "text") return part.text;
                if (part.type === "tool-call") return `[tool: ${part.toolName}]`;
                if (part.type === "tool-result") return "[tool result]";
                return "";
              })
              .filter(Boolean)
              .join(" ");
        return `${speaker}: ${content}`.trim();
      })
      .filter((line) => line.length > 0)
      .join("\n")
      .slice(-limit);

  const summarizeDropped = async (
    session: LocalSession,
    omitted: number,
    model: Parameters<typeof generateText>[0]["model"],
    opening: string | null,
  ): Promise<string> => {
    const cached = session.summary;
    if (cached && cached.through >= omitted) {
      return `# Earlier in this conversation\n\n${cached.text}`;
    }
    // Between full re-summaries, keep the newly dropped turns verbatim so no
    // slice of the conversation is missing from the model's context.
    if (cached && omitted - cached.through < 6) {
      const recent = droppedExcerpt(session, cached.through, omitted, 4_000);
      console.log("[local] compact reuse", {
        agentId: session.agent.id,
        through: cached.through,
        omitted,
        total: session.messages.length,
      });
      return recent
        ? `# Earlier in this conversation\n\n${cached.text}\n\nRecent turns:\n${recent}`
        : `# Earlier in this conversation\n\n${cached.text}`;
    }
    const from = cached?.through ?? 0;
    console.log("[local] compact summarize", {
      agentId: session.agent.id,
      from,
      omitted,
      total: session.messages.length,
    });
    const excerpt = droppedExcerpt(session, from, omitted, 24_000);
    if (!excerpt.trim()) return "";
    const recentVerbatim = droppedExcerpt(
      session,
      Math.max(from, omitted - 4),
      omitted,
      2_500,
    );

    try {
      const result = await generateText({
        model,
        system:
          "Summarise this conversation excerpt for the assistant's own memory. Keep facts, decisions, file paths, open questions, exact options offered, and the user's answers. Plain prose, under 200 words, no preamble.",
        prompt: `${cached ? `Earlier summary:\n${cached.text}\n\n` : ""}New messages:\n${excerpt}`,
        maxOutputTokens: 500,
      });
      const text = result.text.trim();
      if (text) {
        session.summary = { through: omitted, text };
        scheduleSave(session);
        return `# Earlier in this conversation\n\n${text}${recentVerbatim ? `\n\nLatest dropped turns (verbatim):\n${recentVerbatim}` : ""}`;
      }
    } catch (error) {
      console.log("[local] summary failed", { message: String(error) });
    }
    // No summary this time: keep the opening and the most recent dropped turns
    // verbatim so a failed summary does not silently erase the latest context.
    const parts = [
      "# Conversation so far\n\nEarlier turns were omitted to stay inside the context window.",
      opening ? `The conversation began with:\n\n${opening}` : "",
      recentVerbatim ? `Latest dropped turns (verbatim):\n${recentVerbatim}` : "",
    ].filter(Boolean);
    return parts.join("\n\n");
  };

  const runTurn = async (
    session: LocalSession,
    userText: string,
    attachments?: BackendAttachment[],
    options?: { reuseUserMessage?: boolean },
  ) => {
    session.agent.status = "running";
    session.agent.updatedAt = now();
    if (session.agent.title === "New session") {
      const title = userText.trim().split("\n")[0]?.slice(0, 72);
      if (title) session.agent.title = title;
    }
    publishAgent(session);
    emitEvent(session, { type: "turn_started" });

    const controller = new AbortController();
    session.controller = controller;

    console.log("[local] run start", {
      agentId: session.agent.id,
      model: session.agent.model,
      messages: session.messages.length,
    });
    const startedAt = Date.now();
    // The stream can report a failure as an `error` part and then also throw;
    // one row is enough.
    let errorEmitted = false;
    try {
      // Attachments are staged into the workspace before the model sees the
      // turn. This used to sit outside the try, so a failed write rejected
      // unhandled and left the session "running" with nothing to retry.
      const files = await stageAttachments(session, attachments);
      repairMissingAssistantTail(session.messages, session.messageTimes, session.entries);
      if (!options?.reuseUserMessage) {
        session.messages.push({
          role: "user",
          content: userContent(userText, files.images, files.paths),
        });
        session.messageTimes.push(Date.now());
      }
      if (!apiEnabled) {
        throw new Error("Model API is disabled for this workspace.");
      }
      const provider = providerFor(session.agent.provider);
      if (!provider || !provider.apiKey.trim()) {
        throw new Error("Add a model API key in the local connection settings.");
      }
      // An empty string means the model list has not produced one yet; treat it
      // as missing so the first listed model is used.
      normalizeSessionModel(session);
      const modelId = session.agent.model || defaultModelFor(session.agent.provider);
      if (!modelId) {
        throw new Error("No model is available for this provider. Check its API key and model list in Settings.");
      }
      const cachedModel = providerModelCache.get(provider.id)?.models
        .find((entry) => entry.id === modelId);
      // The user's format choice wins. With "auto" the catalog declares each
      // model's native protocol; the Claude prefix is only a last resort for
      // sessions that predate the model list.
      const protocol = provider.format === "anthropic"
        ? "messages"
        : provider.format === "openai"
          ? "chat-completions"
          : cachedModel?.protocol ?? (isClaudeModel(modelId) ? "messages" : "chat-completions");
      const gatewayMessagesBase = anthropicBaseUrl(provider.baseUrl);
      // DeepSeek's own Anthropic API runs `web_search_20250305` server-side. The
      // OpenCode gateway drops that non-function tool for DeepSeek (the model
      // never sees it), so only route direct DeepSeek keys through Messages.
      // Only an endpoint that has not been pinned to a format gets the automatic
      // DeepSeek Messages route: an explicit OpenAI choice must be obeyed.
      const deepSeekMessages = provider.format === "auto" &&
        isDirectDeepSeekBase(provider.baseUrl) &&
        /^deepseek[-.]/i.test(modelId);
      // A chosen Messages endpoint is used as typed; known gateways still get
      // their Anthropic sibling path derived for them.
      const explicitMessagesBase = provider.format === "anthropic"
        ? gatewayMessagesBase ?? (provider.baseUrl.trim() ? provider.baseUrl.trim().replace(/\/+$/, "") : null)
        : null;
      const messagesBase = explicitMessagesBase
        ?? (protocol === "messages"
          ? cachedModel?.apiBaseUrl ?? gatewayMessagesBase
          : deepSeekMessages ? gatewayMessagesBase : null);
      const anthropic = messagesBase
        ? createAnthropic({ apiKey: provider.apiKey, baseURL: messagesBase })
        : null;
      // Hosted search is a capability of the protocol, not of every model on it.
      const hostedSearch = anthropic && (
        deepSeekMessages ||
        (cachedModel ? cachedModel.supportsSearch === true : true)
      );
      const model = anthropic
        ? anthropic(modelId)
        : createOpenAI({
            apiKey: provider.apiKey,
            ...(provider.baseUrl.trim() ? { baseURL: provider.baseUrl.trim() } : {}),
          })(modelId);
      const sessionKind = session.agent.kind === "personal" ? "personal" : "workspace";
      const bot = sessionKind === "personal" ? botFiles?.(session.agent.agentId) : undefined;
      const authorize = (action: string, detail?: string) =>
        authorizePersonalAction(session, action, detail);
      const localTools = createLocalTools({
        cwd: sessionKind === "personal" ? root : normalizeLocalCwd(session.agent.cwd),
        kind: sessionKind,
        ...(sessionKind === "personal" ? { authorize } : {}),
        ...(bot
          ? {
              appendMemory: (text: string, _scope: "workspace" | "global", important: boolean) =>
                appendMemoryAt(bot.memory, text, important),
            }
          : {}),
        ...(orchestrationTools
          ? { extraTools: orchestrationTools(session.agent.id, sessionKind, authorize) }
          : {}),
        askUser: (question, choices) => {
          const id = uniqueId("ask");
          const labels = new Map(choices.map((label, index) => [`option-${index}`, label]));
          const request: BackendPermissionRequest = {
            id,
            kind: "question",
            title: question,
            actions: choices.map((label, index) => ({
              id: `option-${index}`,
              label,
              behavior: "allow" as const,
            })),
          };
          const answer = new Promise<string | null>((resolve) => {
            pendingQuestions.set(id, { resolve, labels, session });
            // Never leave the turn hanging if the reader walks away.
            setTimeout(() => {
              if (pendingQuestions.delete(id)) resolve(null);
            }, 5 * 60_000);
          });
          emitEvent(session, { type: "permission_requested", request });
          for (const listener of permissionListeners) {
            listener({ agentId: session.agent.id, request });
          }
          return answer;
        },
      });
      // The hosted tool owns the `web_search` name; keeping the local keyless
      // tool too would send two tools with the same name.
      const tools = hostedSearch
        ? { ...localTools, web_search: anthropic!.tools.webSearch_20250305({ maxUses: 5 }) }
        : localTools;
      // SOUL.md and memory are read each turn so user edits and remember notes
      // apply to the next message.
      const workspaceCwd = normalizeLocalCwd(session.agent.cwd);
      const [memory, instructions, soul] = sessionKind === "personal"
        ? await Promise.all([
            (bot ? readMemoryInjectionAt(bot.memory) : readLocalGlobalMemory()).catch(() => ""),
            Promise.resolve(""),
            (bot ? readSoulAt(bot.soul) : readPersonalSoul()).catch(() => DEFAULT_SOUL),
          ])
        : [
            ...(await Promise.all([
              readLocalMemory(workspaceCwd).catch(() => ""),
              readLocalInstructions(workspaceCwd).catch(() => ""),
            ])),
            "",
          ];
      const foliosNote = await readFoliosNote().catch(() => "");
      const window = recentMessages(session.messages);
      let summaryNote = "";
      if (window.omitted > 0) {
        summaryNote = await summarizeDropped(session, window.omitted, model, window.opening);
      }
      const systemPrompt = [
        soul || session.systemPrompt,
        `# Current date\n\n${currentDateNote()}\nUser messages start with the local date, time and UTC offset they were sent at, in square brackets; use them to tell how much time passed between turns.`,
        `# Reply style\nReply in the language the user just used unless they ask for another. Apologize at most once for a concrete mistake; after you have acknowledged it, do not bring it up again or open later replies by commenting on your previous tone—just answer the current message.`,
        bot?.name
          ? `# Bot identity\nYour name is ${bot.name}. Use it when referring to yourself; it is managed by the app rather than stored in SOUL.md.`
          : "",
        bot?.label
          ? `# Bot file\nYour persona file is ${bot.label}. When the user describes how you should speak, behave or what you should not do, update this file with edit_file or write_file and briefly tell the user what you saved. Keep SOUL.md for persona, style, responsibilities and boundaries; the bot name comes from the app. Changes apply from the next turn.`
          : "",
        foliosNote,
        instructions ? `# Project instructions\n\n${instructions}` : "",
        memory ? `# Memory\n${memory}` : "",
        summaryNote,
      ]
        .filter(Boolean)
        .join("\n\n");
      const sentAt = session.messageTimes.slice(window.omitted);
      const modelMessages = withMessageTimes(window.messages, sentAt);
      const reasoningPref = usePreferencesStore.getState().modelReasoning[modelId];
      const effort = reasoningPref?.enabled
        ? (["low", "medium", "high", "xhigh", "max"] as const)
            .find((value) => value === reasoningPref.effort)
        : undefined;
      // The level, not a fixed number, decides how much room thinking gets.
      const THINKING_BUDGETS: Record<string, number> = {
        low: 2_048,
        medium: 4_096,
        high: 8_192,
        xhigh: 12_000,
        max: 16_000,
      };
      const thinking = reasoningPref
        ? (reasoningPref.enabled
            ? {
                type: "enabled" as const,
                budgetTokens: THINKING_BUDGETS[reasoningPref.effort ?? "medium"] ?? 4_096,
              }
            : { type: "disabled" as const })
        : deepSeekMessages ? { type: "disabled" as const } : undefined;
      const providerOptions = anthropic && (thinking || effort)
        ? { anthropic: { ...(thinking ? { thinking } : {}), ...(effort ? { effort } : {}) } }
        : undefined;
      const replayThinking = anthropic !== null && thinking?.type === "enabled";
      const result = streamText({
        model,
        ...(providerOptions ? { providerOptions } : {}),
        system: systemPrompt,
        messages: replayThinking ? withThinkingSignatures(modelMessages) : modelMessages,
        ...(replayThinking
          ? {
              // The step after a tool call is where unsigned thinking used to
              // vanish, so it is patched there too.
              prepareStep: ({ messages }: { messages: ModelMessage[] }) => ({
                messages: withThinkingSignatures(messages),
              }),
            }
          : {}),
        // Trust the catalog's output ceiling when it declares one: a flat 8k
        // cap truncated large HTML/SVG cards mid-tool-call. Older or bare
        // endpoints keep the conservative defaults (Chat Completions endpoints
        // such as DeepSeek can cap max_tokens at 8k unless the catalog says
        // otherwise; the Messages path gets room above its thinking budget).
        maxOutputTokens: cachedModel?.maxOutputTokens
          ?? (anthropic && thinking ? 16_000 : 8_192),
        tools,
        stopWhen: stepCountIs(MAX_STEPS),
        abortSignal: controller.signal,
        maxRetries: 1,
        // The provider default is `console.error`, which React Native's dev
        // LogBox turns into a red toast for an error we already turn into a
        // calm interrupted notice. Keep it in the log, not in the UI.
        onError: ({ error }: { error: unknown }) => {
          console.log("[local] provider error", {
            message: error instanceof Error ? error.message : String(error),
          });
        },
        headers: provider.profile.chatHeaders(session.agent.id),
      });

      let streamedChars = 0;
      let finishReason: string | undefined;
      for await (const part of result.fullStream) {
        if (controller.signal.aborted) break;
        switch (part.type) {
          case "text-delta":
            streamedChars += part.text.length;
            emit(session, {
              type: "assistant_message",
              text: part.text,
              messageId: part.id,
            });
            break;
          case "reasoning-delta":
            emit(session, { type: "reasoning", text: part.text });
            break;
          case "tool-call":
            emit(session, {
              type: "tool_call",
              callId: part.toolCallId,
              name: part.toolName,
              status: "running",
              detail: toolDetail(part.input),
              input: part.input,
            });
            break;
          case "tool-result":
            emit(session, {
              type: "tool_call",
              callId: part.toolCallId,
              name: part.toolName,
              status: "completed",
              detail: toolDetail(part.input),
              input: part.input,
            });
            break;
          case "tool-error":
            emit(session, {
              type: "tool_call",
              callId: part.toolCallId,
              name: part.toolName,
              status: "failed",
              detail: toolDetail(part.input),
              input: part.input,
            });
            break;
          case "error": {
            const streamMessage = part.error instanceof Error
              ? part.error.message
              : String(part.error);
            const interrupted = interruptedDuringRun(streamMessage, startedAt);
            // Keep the stack in the device log; the transcript only needs the
            // message, but "undefined is not a function" alone names nothing.
            console.log("[local] stream error", {
              message: streamMessage,
              interrupted,
              stack: part.error instanceof Error ? part.error.stack : undefined,
            });
            errorEmitted = true;
            emit(session, {
              type: "error",
              message: interrupted ? "The turn was interrupted before it finished." : streamMessage,
              ...(interrupted ? { interrupted: true, retryText: userText } : {}),
            });
            break;
          }
          case "finish": {
            finishReason = part.finishReason;
            const usage = usageFrom(part.totalUsage);
            if (usage) {
              const cumulative = addUsage(session.agent.usage, usage);
              session.agent.usage = cumulative;
              emitEvent(session, { type: "usage", usage: cumulative });
            }
            break;
          }
          default:
            break;
        }
      }

      // A provider that stops at its output ceiling ends the stream cleanly, so
      // the reply just stops mid-sentence and looks finished. Say it was cut.
      if (!controller.signal.aborted && !errorEmitted && finishReason === "length") {
        errorEmitted = true;
        emit(session, {
          type: "error",
          message: "The reply reached the model's output limit and was cut off. Ask it to continue.",
        });
      }

      if (!controller.signal.aborted) {
        try {
          const responseMessages = await result.responseMessages;
          session.messages.push(...responseMessages);
          for (let i = 0; i < responseMessages.length; i += 1) session.messageTimes.push(Date.now());
        } catch {
          // The visible transcript is already complete; history can retry on the next turn.
        }
      }
      session.agent.updatedAt = now();
      session.agent.status = "idle";
      publishAgent(session);
      console.log("[local] run done", {
        agentId: session.agent.id,
        aborted: controller.signal.aborted,
        streamedChars,
        finishReason,
      });
      emitEvent(session, {
        type: controller.signal.aborted ? "turn_canceled" : errorEmitted ? "turn_failed" : "turn_completed",
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const canceled = controller.signal.aborted;
      const interrupted = !canceled && interruptedDuringRun(message, startedAt);
      console.log("[local] run failed", {
        agentId: session.agent.id,
        message,
        interrupted,
        backgroundedSince: leftForegroundAt >= startedAt,
        stack: error instanceof Error ? error.stack : undefined,
      });
      // A turn the reader stopped does not need an error row of its own; the
      // turn_canceled event already ends it.
      if (!canceled && !errorEmitted) {
        emit(session, {
          type: "error",
          message: interrupted ? "The turn was interrupted before it finished." : message,
          ...(interrupted ? { interrupted: true, retryText: userText } : {}),
        });
      }
      session.agent.status = "idle";
      session.agent.updatedAt = now();
      publishAgent(session);
      emitEvent(session, {
        type: canceled ? "turn_canceled" : "turn_failed",
      });
    } finally {
      if (session.controller === controller) session.controller = null;
      if (repairMissingAssistantTail(session.messages, session.messageTimes, session.entries)) {
        console.log("[local] repaired missing assistant tail", {
          agentId: session.agent.id,
        });
      }
      // Flush the final model history now instead of leaving it only in the
      // debounced timer; backgrounding right after a reply used to lose it.
      void persistSession(session);
    }
  };

  return {
    kind: "local",

    async connect() {
      console.log("[local] connect start", {
        providers: providers.length,
        hasKey: providers.some((provider) => Boolean(provider.apiKey)),
        search: Boolean(searchApiKey),
        apiEnabled,
      });
      publishStatus({ status: "connecting", attempt: 1 });
      try {
        root = await ensureLocalWorkspace();
        if (closed) throw new Error("Connection was closed.");
        await loadPersistedSessions();
        console.log("[local] connect ready", { root, sessions: sessions.size });
        publishStatus({ status: "connected" });
      } catch (error) {
        publishStatus({
          status: "disconnected",
          reason: error instanceof Error ? error.message : "Could not prepare the local workspace.",
        });
        throw error;
      }
    },

    reconfigure(next) {
      if (closed) return;
      const before = new Map(
        providers.map((provider) => [
          provider.id,
          { apiKey: provider.apiKey, baseUrl: provider.baseUrl, format: provider.format },
        ]),
      );
      providers = buildProviders(next.providers);
      apiEnabled = providers.some((provider) => Boolean(provider.apiKey.trim()));
      searchApiKey = next.searchApiKey;
      for (const provider of providers) {
        const previous = before.get(provider.id);
        if (
          !previous ||
          previous.apiKey !== provider.apiKey ||
          previous.baseUrl !== provider.baseUrl ||
          previous.format !== provider.format
        ) {
          // A different endpoint or key lists different models; the cached
          // catalog belongs to the old credentials.
          providerModelCache.delete(provider.id);
        }
      }
      // Sessions survive by id. One whose provider disappeared moves to the
      // first configured provider and lets the UI re-pick a model.
      const fallback = providers[0];
      for (const session of sessions.values()) {
        if (providers.some((provider) => provider.id === session.agent.provider)) continue;
        session.agent.provider = fallback?.id ?? "local-0";
        session.agent.model = "";
        publishAgent(session);
      }
    },

    async flush() {
      for (const session of sessions.values()) {
        const timer = saveTimers.get(session.agent.id);
        if (timer) clearTimeout(timer);
        saveTimers.delete(session.agent.id);
      }
      await Promise.all([...sessions.values()].map((session) => persistSession(session)));
    },

    async close() {
      closed = true;
      flushOnBackground.remove();
      for (const session of sessions.values()) session.controller?.abort();
      await this.flush();
      sessions.clear();
      publishStatus({ status: "disposed" });
    },

    setReconnectEnabled() {},

    getConnectionState() {
      return state;
    },

    subscribeConnectionStatus(listener) {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },

    getLastServerInfoMessage() {
      return { version: "local-harness" };
    },

    async fetchWorkspaces(): Promise<BackendWorkspacesResult> {
      if (!root) root = await ensureLocalWorkspace();
      return {
        entries: [{
          id: "local-workspace",
          title: "Home",
          name: "Home",
          workspaceDirectory: root,
          rootPath: root,
          displayName: "Home",
        }],
        pageInfo: { hasMore: false, nextCursor: null },
      };
    },

    async fetchAgents(_options?: FetchAgentsOptions): Promise<BackendAgentsResult> {
      for (const session of sessions.values()) normalizeSessionModel(session);
      const entries: BackendAgentEntry[] = [...sessions.values()]
        .filter((session) => !session.agent.archivedAt)
        .sort((a, b) => b.agent.updatedAt.localeCompare(a.agent.updatedAt))
        .map((session) => ({ agent: session.agent }));
      return { entries, pageInfo: { hasMore: false, nextCursor: null } };
    },

    async fetchAgent(agentId) {
      const session = sessions.get(agentId);
      if (!session) return null;
      normalizeSessionModel(session);
      return { agent: session.agent };
    },

    async createAgent(createOptions: CreateAgentOptions) {
      // Local is a single personal assistant whose computer is the sandbox
      // root; every conversation is one of its sessions.
      const kind = "personal" as const;
      const workspaceCwd = normalizeLocalCwd(root);
      // Models belong to a provider; fall back to the first configured one so a
      // new session does not start on a provider the user never set up.
      const preferred = providers.find((entry) => entry.apiKey.trim()) ?? providers[0];
      const provider = providerFor(createOptions.provider) ?? preferred;
      const models = apiEnabled && provider ? await loadModels(provider) : [];
      const defaultModel = models.find((entry) => entry.isDefault)?.id ?? models[0]?.id ?? "";
      const agent = createSession(
        workspaceCwd,
        createOptions.model ?? defaultModel,
        provider?.id ?? "local-0",
        createOptions.systemPrompt || DEFAULT_SOUL,
        kind,
        createOptions.agentId,
      ).agent;
      console.log("[local] createAgent", { id: agent.id, cwd: agent.cwd, model: agent.model });
      return agent;
    },

    async archiveAgent(agentId) {
      const session = sessions.get(agentId);
      if (!session) return;
      session.controller?.abort();
      session.agent.archivedAt = now();
      session.agent.updatedAt = now();
      publishAgent(session);
    },

    async renameAgent(agentId, title) {
      const session = requireSession(agentId);
      const next = title.trim();
      if (!next) throw new Error("Session name cannot be empty.");
      session.agent.title = next;
      session.agent.updatedAt = now();
      publishAgent(session);
    },

    async cancelAgent(agentId) {
      const session = sessions.get(agentId);
      session?.controller?.abort();
    },

    async setAgentModel(agentId, model) {
      const session = requireSession(agentId);
      const next = model || defaultModelFor(session.agent.provider);
      const [providerId] = next.includes("/") ? next.split("/", 1) : [];
      if (providerId && providers.some((entry) => entry.id === providerId)) {
        session.agent.provider = providerId;
        session.agent.model = next.slice(providerId.length + 1);
      } else {
        session.agent.model = next;
      }
      session.agent.updatedAt = now();
      publishAgent(session);
    },

    async setAgentRouting(agentId, routing) {
      const session = requireSession(agentId);
      if (routing.provider && providers.some((entry) => entry.id === routing.provider)) {
        session.agent.provider = routing.provider;
      }
      if (routing.model !== undefined) {
        session.agent.model = routing.model || defaultModelFor(session.agent.provider);
      }
      session.agent.updatedAt = now();
      publishAgent(session);
    },

    createMessageId() {
      return uniqueId("local-message");
    },

    async sendAgentMessage(agentId, text, sendOptions?: { messageId?: string; attachments?: BackendAttachment[] }) {
      const session = requireSession(agentId);
      console.log("[local] send", { agentId, length: text.length, model: session.agent.model });
      if (session.agent.status === "running") {
        throw new Error("This session is already running.");
      }
      // Keep the chosen images on the timeline item so history restored from
      // the persisted session still shows them.
      const images = imageAttachments(sendOptions?.attachments).map(imageDataUri);
      emit(session, {
        type: "user_message",
        text,
        messageId: sendOptions?.messageId,
        ...(images.length > 0 ? { images } : {}),
      });
      void runTurn(session, text, sendOptions?.attachments);
    },

    async retryAgentTurn(agentId, expectedText?: string) {
      const session = requireSession(agentId);
      if (session.agent.status === "running" || session.controller) {
        throw new Error("This session is already running.");
      }
      let index = session.messages.length - 1;
      while (index >= 0 && session.messages[index]?.role !== "user") index -= 1;

      let prompt: string | null = null;
      if (index >= 0) {
        const lastText = userMessageText(session.messages[index]!);
        // An attached file appends a note to the saved text, so match on the
        // original prefix rather than exact equality.
        if (!expectedText || lastText === expectedText || lastText.startsWith(expectedText)) {
          prompt = lastText;
          // A failed attempt can leave an assistant fragment or tool call behind
          // the prompt. Drop that debris so the retry starts from the prompt.
          session.messages.splice(index + 1);
          session.messageTimes.splice(index + 1);
        }
      }
      if (!prompt) {
        // The prompt never made it into the saved history (the app died right
        // after sending). Append it rather than rerunning an older turn.
        const fallback = (expectedText ?? "").trim();
        if (!fallback) throw new Error("There is no user message to retry.");
        session.messages.push({ role: "user", content: fallback });
        session.messageTimes.push(Date.now());
        prompt = fallback;
      }
      console.log("[local] retry", { agentId, length: prompt.length });
      // Keep the prompt that is already in history: appending another copy made
      // the model think the reader had sent the same message several times.
      void runTurn(session, prompt, undefined, { reuseUserMessage: true });
    },

    async fetchAgentTimeline(agentId, timelineOptions?: FetchAgentTimelineOptions): Promise<BackendAgentTimeline> {
      const session = requireSession(agentId);
      const limit = Math.max(1, Math.min(500, timelineOptions?.limit ?? 500));
      const before = timelineOptions?.beforeSeq;
      const pool = before === undefined
        ? session.entries
        : session.entries.filter((entry) => entry.seqEnd < before);
      const entries = pool.slice(-limit);
      return {
        agentId,
        agent: session.agent,
        epoch: session.epoch,
        window: {
          minSeq: entries[0]?.seqStart ?? 0,
          maxSeq: session.seq,
          nextSeq: session.seq + 1,
        },
        entries,
      };
    },

    async listDirectory(cwd: string, path: string): Promise<BackendDirectory> {
      // Pass the requested folder through: listing above the app sandbox must
      // fail instead of silently falling back to the workspace root.
      return listLocalDirectory(cwd, path);
    },

    async readFile(cwd: string, path: string): Promise<BackendFile> {
      return readLocalFile(normalizeLocalCwd(cwd), path);
    },

    async writeTextFile(cwd: string, path: string, text: string): Promise<void> {
      await writeLocalText(normalizeLocalCwd(cwd), path, text);
    },

    async writeBinaryFile(cwd: string, path: string, bytes: Uint8Array): Promise<void> {
      await writeLocalBinary(normalizeLocalCwd(cwd), path, bytes);
    },

    async createDirectory(cwd: string, path: string): Promise<void> {
      await makeLocalDirectory(normalizeLocalCwd(cwd), path);
    },

    async moveEntry(cwd: string, from: string, to: string): Promise<void> {
      await moveLocalEntry(normalizeLocalCwd(cwd), from, to);
    },

    async trashEntry(cwd: string, path: string): Promise<void> {
      await trashLocalEntry(normalizeLocalCwd(cwd), path);
    },

    async getProvidersSnapshot(): Promise<BackendProvidersSnapshot> {
      if (!apiEnabled) return { entries: [] };
      const entries: BackendProvidersSnapshot["entries"] = [];
      for (const provider of providers) {
        const hasKey = Boolean(provider.apiKey.trim());
        const models = hasKey ? await loadModels(provider) : [];
        entries.push({
          provider: provider.id,
          label: provider.label,
          status: hasKey ? "ready" : "error",
          enabled: true,
          ...(hasKey ? {} : { error: "Add an API key for this provider." }),
          models,
        });
      }
      console.log("[local] providers", {
        count: entries.length,
        providers: entries.map((entry) => entry.provider),
      });
      return { entries };
    },

    async respondToPermission(_agentId: string, requestId: string, response: BackendPermissionResponse) {
      const pending = pendingQuestions.get(requestId);
      if (!pending) return;
      pendingQuestions.delete(requestId);
      const selected = response.selectedActionId
        ? pending.labels.get(response.selectedActionId) ?? null
        : null;
      const echoed = (selected ?? response.answer ?? "").trim();
      if (response.behavior !== "deny" && echoed) {
        // The card disappears once answered; echo the reader's choice into the
        // transcript so it stays visible and survives a reload.
        emit(pending.session, { type: "user_message", text: echoed, questionAnswer: true });
      }
      pending.resolve(response.behavior === "deny" ? null : selected);
    },

    onAgentStream(listener) {
      streamListeners.add(listener);
      return () => streamListeners.delete(listener);
    },

    onAgentUpdate(listener) {
      updateListeners.add(listener);
      return () => updateListeners.delete(listener);
    },

    onPermissionRequest(listener) {
      permissionListeners.add(listener);
      return () => permissionListeners.delete(listener);
    },
  };
}

export function localHarnessWorkspaceRoot(): string {
  return localWorkspaceRoot().replace(/\/+$/, "");
}
