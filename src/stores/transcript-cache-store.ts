import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import type { StreamItem } from "../types/stream";
import { useBackendCatalogStore } from "./backend-catalog-store";
import { useConnectionStore } from "./connection-store";
import { setAbandonedTranscriptHandler, useSessionStore } from "./session-store";

// The last visible conversation, kept so the chat pane is not blank while the
// app is reconnecting. It is display-only: the session store still decides when
// a real agent is live, so input stays disabled until that restore completes.

const CACHE_KEY = "clacko-transcript-cache";
// A few recent conversations, persisted when they are left, so reopening one
// (or relaunching the app) does not wait on a history read that can take
// several seconds on a long session.
const SESSIONS_KEY = "clacko-transcript-sessions";
const MAX_ITEMS = 300;
const MAX_CHARS = 300_000;
const MAX_SESSIONS_CHARS = 400_000;
const MAX_PERSISTED_SESSIONS = 4;
// Images are data URIs and much bigger than text. The open conversation keeps
// them in memory so switching back paints the real transcript at once; only
// the single cold-start snapshot persists a bounded set of them.
const MAX_PERSISTED_IMAGE_CHARS = 1_200_000;
const SAVE_DELAY_MS = 1_200;

export interface CachedTranscript {
  connectionId: string | null;
  cwd: string;
  workspaceId: string | null;
  /** Bot that owns this personal conversation, when it is one. */
  botId?: string | null;
  agentId: string;
  title: string;
  provider: string | null;
  model: string | null;
  tail: StreamItem[];
  head: StreamItem[];
  savedAt: string;
}

interface TranscriptCacheStore {
  snapshot: CachedTranscript | null;
  // One entry per session seen during this launch, keyed by connection+agent.
  // `snapshot` only remembers the last conversation, which is what a cold start
  // reconnects into; switching between sessions needs whichever one you left.
  sessions: Record<string, CachedTranscript>;
  setSnapshot: (snapshot: CachedTranscript | null) => void;
  remember: (snapshot: CachedTranscript) => void;
}

const MAX_REMEMBERED = 12;

export function transcriptCacheKey(connectionId: string | null, agentId: string): string {
  return `${connectionId ?? "none"}::${agentId}`;
}

export const useTranscriptCacheStore = create<TranscriptCacheStore>()((set) => ({
  snapshot: null,
  sessions: {},
  setSnapshot: (snapshot) => set({ snapshot }),
  remember: (snapshot) => {
    // Switching away before the history read landed leaves nothing to remember.
    // Replacing the older copy with an empty one is what made a session that
    // had been visited twice still open with a loading line.
    if (snapshot.tail.length === 0 && snapshot.head.length === 0) return;
    set((state) => {
      const key = transcriptCacheKey(snapshot.connectionId, snapshot.agentId);
      const sessions = { ...state.sessions, [key]: snapshot };
      const keys = Object.keys(sessions);
      if (keys.length > MAX_REMEMBERED) {
        // Oldest first: the conversation you left longest ago is the least
        // likely to be the one you switch back to next.
        keys
          .sort(
            (a, b) =>
              (sessions[a]?.savedAt ?? "").localeCompare(sessions[b]?.savedAt ?? ""),
          )
          .slice(0, keys.length - MAX_REMEMBERED)
          .forEach((stale) => delete sessions[stale]);
      }
      return { sessions };
    });
    void persistSessions(useTranscriptCacheStore.getState().sessions);
  },
}));

// Latest transcript per target (bot or workspace), refreshed on every session
// state change rather than only when leaving a session. A switch can look this
// up directly, without first knowing the target's agent id.
const latestByTarget = new Map<string, CachedTranscript>();

function targetCacheKey(filter: {
  connectionId: string | null;
  cwd?: string | null;
  workspaceId?: string | null;
  botId?: string | null;
}): string | null {
  const connection = filter.connectionId ?? "";
  if (filter.botId) return `${connection}::bot::${filter.botId}`;
  if (filter.cwd) {
    const cwd = filter.cwd.replace(/\\/g, "/").replace(/\/+$/, "");
    return `${connection}::ws::${cwd}`;
  }
  return null;
}

export function rememberTranscriptTarget(
  filter: {
    connectionId: string | null;
    cwd?: string | null;
    workspaceId?: string | null;
    botId?: string | null;
  },
  snapshot: CachedTranscript,
): void {
  if (snapshot.tail.length === 0 && snapshot.head.length === 0) return;
  const key = targetCacheKey(filter);
  if (key) latestByTarget.set(key, snapshot);
  // Make sure the per-session map also has a copy as soon as a conversation
  // has content, so its title/transcript are available to the chat panel even
  // before the session is "left" and remembered by the key-change path.
  const sessionKey = transcriptCacheKey(snapshot.connectionId, snapshot.agentId);
  const existing = useTranscriptCacheStore.getState().sessions[sessionKey];
  if (!existing || existing.tail.length === 0) {
    useTranscriptCacheStore.getState().remember(snapshot);
  } else if (existing.title !== snapshot.title && snapshot.title) {
    useTranscriptCacheStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [sessionKey]: { ...state.sessions[sessionKey]!, title: snapshot.title },
      },
    }));
  }
}

export function cachedTranscriptForTarget(filter: {
  connectionId: string | null;
  cwd?: string | null;
  workspaceId?: string | null;
  botId?: string | null;
}): CachedTranscript | null {
  const key = targetCacheKey(filter);
  if (!key) return null;
  const hit = latestByTarget.get(key);
  if (!hit || (hit.tail.length === 0 && hit.head.length === 0)) return null;
  return hit;
}

// Oldest first, so `.slice(-n)` keeps the n most recently left sessions.
function bySavedAt(map: Record<string, CachedTranscript>): string[] {
  return Object.keys(map).sort((a, b) =>
    (map[a]?.savedAt ?? "").localeCompare(map[b]?.savedAt ?? ""),
  );
}

async function persistSessions(map: Record<string, CachedTranscript>): Promise<void> {
  const keys = bySavedAt(map).slice(-MAX_PERSISTED_SESSIONS);
  const kept: Record<string, CachedTranscript> = {};
  // The in-memory map keeps images for fast switching; the persisted copy stays
  // text-only so several sessions never exhaust AsyncStorage on the web.
  for (const key of keys) {
    const snapshot = map[key]!;
    const trimmed = trimImagePayload(snapshot.tail, snapshot.head, 0);
    kept[key] = { ...snapshot, tail: trimmed.tail, head: trimmed.head };
  }
  let raw = JSON.stringify(kept);
  while (raw.length > MAX_SESSIONS_CHARS && Object.keys(kept).length > 1) {
    delete kept[bySavedAt(kept)[0]!];
    raw = JSON.stringify(kept);
  }
  // One oversized conversation still lives in the single-snapshot cache; do
  // not let it crowd out the rest of the map.
  if (raw.length > MAX_SESSIONS_CHARS) return;
  try {
    await AsyncStorage.setItem(SESSIONS_KEY, raw);
  } catch {
    // A failed write only costs the next launch its instant paint.
  }
}

/** The best transcript to stand in for a session whose live tail is empty. */
export function useCachedTranscript(
  connectionId: string | null,
  agentId: string | null,
): CachedTranscript | null {
  // A brand-new session has no transcript yet: showing the last session's
  // snapshot while its agent is being created mixed records between sessions.
  const initializingWithoutAgent = useSessionStore(
    (state) =>
      state.agentId === null &&
      (state.agentStatus === "initializing" || state.agentStatus === "error"),
  );
  return useTranscriptCacheStore((state) => {
    if (initializingWithoutAgent) return null;
    if (agentId) {
      // Agent ids are unique across connections, so a hit under another
      // connection key (captured while connecting) is still this session.
      const remembered =
        state.sessions[transcriptCacheKey(connectionId, agentId)] ??
        Object.values(state.sessions).find((entry) => entry.agentId === agentId);
      if (remembered) return remembered;
      // The single cold-start snapshot belongs to the session it was saved
      // from; never fall back to it for a different agent.
      return state.snapshot?.agentId === agentId ? state.snapshot : null;
    }
    return state.snapshot;
  });
}

/** The cached transcript for one exact session id, when it has content. */
export function cachedTranscriptForAgent(
  connectionId: string | null,
  agentId: string | null,
): CachedTranscript | null {
  if (!agentId) return null;
  const state = useTranscriptCacheStore.getState();
  const entry = state.sessions[transcriptCacheKey(connectionId, agentId)]
    ?? Object.values(state.sessions).find((item) => item.agentId === agentId)
    ?? (state.snapshot?.agentId === agentId ? state.snapshot : undefined);
  if (!entry) return null;
  if (!connectionId || !entry.connectionId || entry.connectionId === connectionId) {
    if (entry.tail.length > 0 || entry.head.length > 0) return entry;
  }
  return null;
}

/**
 * The cached conversation id for a target bot or workspace, used to paint the
 * remembered transcript the moment the switch starts.
 */
export function cachedTranscriptSnapshotFor(filter: {
  connectionId: string | null;
  cwd?: string | null;
  workspaceId?: string | null;
  botId?: string | null;
}): CachedTranscript | null {
  const state = useTranscriptCacheStore.getState();
  const entries = [
    ...Object.values(state.sessions),
    ...(state.snapshot ? [state.snapshot] : []),
  ].filter((entry) =>
    entry.tail.length > 0 || entry.head.length > 0);

  const normalize = (value: string) => value.replace(/\\/g, "/").replace(/\/+$/, "");
  const matchConnection = (entry: CachedTranscript) =>
    !filter.connectionId || !entry.connectionId || entry.connectionId === filter.connectionId;
  const newest = (list: CachedTranscript[]) =>
    list.sort((a, b) => b.savedAt.localeCompare(a.savedAt))[0] ?? null;

  if (filter.botId) {
    const hit = newest(entries.filter((entry) => matchConnection(entry) && entry.botId === filter.botId));
    if (hit) return hit;
  }
  if (filter.cwd) {
    const target = normalize(filter.cwd);
    const sameCwd = entries.filter((entry) => {
      if (!matchConnection(entry) || normalize(entry.cwd) !== target) return false;
      return !filter.botId;
    });
    const hit = newest(sameCwd.filter((entry) =>
      filter.workspaceId != null && entry.workspaceId === filter.workspaceId,
    )) ?? newest(sameCwd);
    if (hit) return hit;
  }
  return null;
}

/** The cached conversation id for a target bot or workspace, used to paint the
 *  remembered transcript the moment the switch starts. */
export function cachedTranscriptAgentFor(filter: {
  connectionId: string | null;
  cwd?: string | null;
  workspaceId?: string | null;
  botId?: string | null;
}): string | null {
  return cachedTranscriptSnapshotFor(filter)?.agentId ?? null;
}

function cacheableItems(items: StreamItem[]): StreamItem[] {
  return items.slice(-MAX_ITEMS);
}

/**
 * Keep attached images only while the total data-URI budget allows, newest
 * message first. A message's images are kept or dropped together so a cached
 * bubble never claims to have fewer pictures than were sent.
 */
function trimImagePayload(
  tail: StreamItem[],
  head: StreamItem[],
  maxChars: number,
): Pick<CachedTranscript, "tail" | "head"> {
  const budget = { remaining: maxChars };
  const slim = (items: StreamItem[]): StreamItem[] => {
    const next = items.slice();
    for (let index = next.length - 1; index >= 0; index -= 1) {
      const item = next[index]!;
      if (item.kind !== "user_message" || !item.images?.length) continue;
      const size = item.images.reduce((sum, uri) => sum + uri.length, 0);
      if (size <= budget.remaining) {
        budget.remaining -= size;
      } else {
        next[index] = { ...item, images: undefined };
      }
    }
    return next;
  };
  // The streaming head is newer than anything already committed to the tail.
  const slimHead = slim(head);
  const slimTail = slim(tail);
  return { tail: slimTail, head: slimHead };
}

function sessionTitle(connectionId: string | null, agentId: string): string {
  if (!connectionId) return "AI Assistant";
  const source = useBackendCatalogStore.getState().entries
    .find((entry) => entry.connectionId === connectionId);
  return source?.sessions
    .find((entry) => entry.agent.id === agentId)
    ?.agent.title?.trim() || "AI Assistant";
}

function snapshotFrom(session: {
  agentId: string | null;
  cwd: string | null;
  workspaceId: string | null;
  botId?: string | null;
  provider: string | null;
  model: string | null;
  tail: StreamItem[];
  head: StreamItem[];
}): CachedTranscript | null {
  if (!session.agentId || !session.cwd) return null;
  const connectionId = useConnectionStore.getState().activeConnectionId;
  return {
    connectionId,
    cwd: session.cwd,
    workspaceId: session.workspaceId,
    botId: session.botId ?? null,
    agentId: session.agentId,
    title: sessionTitle(connectionId, session.agentId),
    provider: session.provider,
    model: session.model,
    tail: cacheableItems(session.tail),
    head: cacheableItems(session.head),
    savedAt: new Date().toISOString(),
  };
}

function buildSnapshot(): CachedTranscript | null {
  return snapshotFrom(useSessionStore.getState());
}

async function saveSnapshot(): Promise<void> {
  const snapshot = buildSnapshot();
  if (!snapshot) return;
  // An empty conversation is usually a session whose history is still loading,
  // not one that was cleared. Keep the last real transcript for cold start.
  if (snapshot.tail.length === 0 && snapshot.head.length === 0) return;
  const trimmed = trimImagePayload(snapshot.tail, snapshot.head, MAX_PERSISTED_IMAGE_CHARS);
  const persisted: CachedTranscript = { ...snapshot, tail: trimmed.tail, head: trimmed.head };
  const maxRaw = MAX_CHARS + MAX_PERSISTED_IMAGE_CHARS;
  let raw = JSON.stringify(persisted);
  while (raw.length > maxRaw && persisted.tail.length > 1) {
    persisted.tail = persisted.tail.slice(Math.ceil(persisted.tail.length / 4));
    raw = JSON.stringify(persisted);
  }
  if (raw.length > maxRaw) return;
  try {
    await AsyncStorage.setItem(CACHE_KEY, raw);
    // Keep the full image set in memory; the persisted copy is bounded only to
    // fit storage.
    useTranscriptCacheStore.getState().setSnapshot(snapshot);
  } catch {
    // A failed cache write must not affect the live session.
  }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleSave(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void saveSnapshot();
  }, SAVE_DELAY_MS);
}

/** Flush the visible conversation, e.g. when the app goes to the background. */
export async function flushTranscriptCache(): Promise<void> {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  await saveSnapshot();
}

async function loadSnapshot(): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<CachedTranscript>;
    if (
      typeof parsed.agentId !== "string" ||
      typeof parsed.cwd !== "string" ||
      typeof parsed.title !== "string" ||
      !Array.isArray(parsed.tail) ||
      !Array.isArray(parsed.head)
    ) return;
    useTranscriptCacheStore.getState().setSnapshot({
      ...(parsed as CachedTranscript),
      cwd: parsed.cwd,
    });
  } catch {
    // A corrupt cache falls back to the live session only.
  }
}

async function loadSessions(): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(SESSIONS_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, Partial<CachedTranscript>>;
    const sessions: Record<string, CachedTranscript> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (
        !value ||
        typeof value.agentId !== "string" ||
        typeof value.cwd !== "string" ||
        !Array.isArray(value.tail) ||
        !Array.isArray(value.head)
      ) continue;
      sessions[key] = value as CachedTranscript;
    }
    if (Object.keys(sessions).length === 0) return;
    // Anything remembered since this read started is newer and wins.
    useTranscriptCacheStore.setState((state) => ({
      sessions: { ...sessions, ...state.sessions },
    }));
  } catch {
    // A corrupt map falls back to the live session only.
  }
}

// A history read that finished after the user switched away still describes a
// real conversation. Keep it, so the next visit does not re-read it.
setAbandonedTranscriptHandler((transcript) => {
  const connectionId = useConnectionStore.getState().activeConnectionId;
  useTranscriptCacheStore.getState().remember({
    connectionId,
    cwd: transcript.cwd,
    workspaceId: transcript.workspaceId,
    botId: transcript.botId ?? null,
    agentId: transcript.agentId,
    title: sessionTitle(connectionId, transcript.agentId),
    provider: transcript.provider,
    model: transcript.model,
    tail: cacheableItems(transcript.tail),
    head: cacheableItems(transcript.head),
    savedAt: new Date().toISOString(),
  });
});

void loadSnapshot();
void loadSessions();

// What the previous session was showing, captured before the store switches to
// the next one. On switch, the outgoing transcript is remembered so coming back
// paints it immediately instead of waiting on a history round-trip.
let lastSession: { key: string; snapshot: CachedTranscript } | null = null;

useSessionStore.subscribe(
  (state) => ({
    agentId: state.agentId,
    cwd: state.cwd,
    workspaceId: state.workspaceId,
    botId: state.botId,
    provider: state.provider,
    model: state.model,
    tail: state.tail,
    head: state.head,
  }),
  (state) => {
    const key = state.agentId
      ? transcriptCacheKey(useConnectionStore.getState().activeConnectionId, state.agentId)
      : "";
    if (lastSession && lastSession.key && lastSession.key !== key) {
      useTranscriptCacheStore.getState().remember(lastSession.snapshot);
    }
    const current = key ? snapshotFrom(state) : null;
    if (current) {
      rememberTranscriptTarget(
        {
          connectionId: current.connectionId,
          cwd: current.cwd,
          workspaceId: current.workspaceId,
          botId: current.botId ?? null,
        },
        current,
      );
    }
    lastSession = key && current ? { key, snapshot: current } : null;
    scheduleSave();
  },
  {
    equalityFn: (left, right) =>
      left.agentId === right.agentId &&
      left.cwd === right.cwd &&
      left.workspaceId === right.workspaceId &&
      left.botId === right.botId &&
      left.provider === right.provider &&
      left.model === right.model &&
      left.tail === right.tail &&
      left.head === right.head,
  },
);
