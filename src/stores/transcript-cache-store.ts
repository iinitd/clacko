import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import type { StreamItem } from "../types/stream";
import { useBackendCatalogStore } from "./backend-catalog-store";
import { useConnectionStore } from "./connection-store";
import { useSessionStore } from "./session-store";

// The last visible conversation, kept so the chat pane is not blank while the
// app is reconnecting. It is display-only: the session store still decides when
// a real agent is live, so input stays disabled until that restore completes.

const CACHE_KEY = "clacko-transcript-cache";
const MAX_ITEMS = 300;
const MAX_CHARS = 300_000;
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
  setSnapshot: (snapshot: CachedTranscript | null) => void;
}

export const useTranscriptCacheStore = create<TranscriptCacheStore>()((set) => ({
  snapshot: null,
  setSnapshot: (snapshot) => set({ snapshot }),
}));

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

function buildSnapshot(): CachedTranscript | null {
  const session = useSessionStore.getState();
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

async function saveSnapshot(): Promise<void> {
  const snapshot = buildSnapshot();
  if (!snapshot) return;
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

void loadSnapshot();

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
  () => scheduleSave(),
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
