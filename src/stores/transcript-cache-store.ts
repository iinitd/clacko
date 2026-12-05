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
const SAVE_DELAY_MS = 1_200;

export interface CachedTranscript {
  connectionId: string | null;
  cwd: string;
  workspaceId: string | null;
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

// Oldest first, so `.slice(-n)` keeps the n most recently left sessions.
function bySavedAt(map: Record<string, CachedTranscript>): string[] {
  return Object.keys(map).sort((a, b) =>
    (map[a]?.savedAt ?? "").localeCompare(map[b]?.savedAt ?? ""),
  );
}

async function persistSessions(map: Record<string, CachedTranscript>): Promise<void> {
  const keys = bySavedAt(map).slice(-MAX_PERSISTED_SESSIONS);
  const kept: Record<string, CachedTranscript> = {};
  for (const key of keys) kept[key] = map[key]!;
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
  return useTranscriptCacheStore((state) => {
    if (agentId) {
      // Agent ids are unique across connections, so a hit under another
      // connection key (captured while connecting) is still this session.
      const remembered =
        state.sessions[transcriptCacheKey(connectionId, agentId)] ??
        Object.values(state.sessions).find((entry) => entry.agentId === agentId);
      if (remembered) return remembered;
    }
    return state.snapshot;
  });
}

function cacheableItems(items: StreamItem[]): StreamItem[] {
  return items.slice(-MAX_ITEMS).map((item) => {
    // Attached images are data URIs and can be larger than the whole transcript.
    if (item.kind !== "user_message" || !item.images?.length) return item;
    return { ...item, images: undefined };
  });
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
  let raw = JSON.stringify(snapshot);
  while (raw.length > MAX_CHARS && snapshot.tail.length > 1) {
    snapshot.tail = snapshot.tail.slice(Math.ceil(snapshot.tail.length / 4));
    raw = JSON.stringify(snapshot);
  }
  if (raw.length > MAX_CHARS) return;
  try {
    await AsyncStorage.setItem(CACHE_KEY, raw);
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
    lastSession = key && current ? { key, snapshot: current } : null;
    scheduleSave();
  },
  {
    equalityFn: (left, right) =>
      left.agentId === right.agentId &&
      left.cwd === right.cwd &&
      left.workspaceId === right.workspaceId &&
      left.provider === right.provider &&
      left.model === right.model &&
      left.tail === right.tail &&
      left.head === right.head,
  },
);
