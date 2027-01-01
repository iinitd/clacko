import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { useContentStore } from "../content/content-store";
import { useEditorStore } from "./editor-store";
import { useConnectionStore } from "./connection-store";
import { usePreferencesStore } from "./preferences-store";
import { useSessionStore } from "./session-store";

// The last opened document per workspace, kept so the reading pane has content
// immediately when switching back to a workspace. Display-only until the live
// connection reopens the file; the editor state is seeded from it and then
// replaced by the normal loader.

const CACHE_KEY = "clacko-document-cache";
const MAX_CHARS = 1_200_000;
const MAX_ENTRIES = 8;
const SAVE_DELAY_MS = 1_200;

export interface CachedDocument {
  connectionId: string | null;
  cwd: string;
  path: string;
  title: string;
  pluginId: string;
  content: string;
  editable: boolean;
  mode: "preview" | "edit";
  savedAt: string;
}

interface DocumentCacheStore {
  // Keyed by connection + cwd so every opened workspace keeps its last document.
  snapshots: Record<string, CachedDocument>;
  setSnapshots: (snapshots: Record<string, CachedDocument>) => void;
}

export const useDocumentCacheStore = create<DocumentCacheStore>()((set) => ({
  snapshots: {},
  setSnapshots: (snapshots) => set({ snapshots }),
}));

function cacheKey(connectionId: string | null, cwd: string): string {
  return `${connectionId ?? ""}\u0000${cwd}`;
}

function activeCwd(): string | null {
  return useSessionStore.getState().cwd ?? usePreferencesStore.getState().lastCwd ?? null;
}

function buildSnapshot(): CachedDocument | null {
  const editor = useEditorStore.getState();
  if (!editor.documentPath) return null;
  const cwd = activeCwd();
  if (!cwd) return null;
  const active = useContentStore.getState().active;
  // Only file-scope documents have an editor content snapshot that can be
  // restored into the same renderer.
  if (active.path !== editor.documentPath) return null;
  const connectionId = useConnectionStore.getState().activeConnectionId;
  return {
    connectionId,
    cwd,
    path: editor.documentPath,
    title: editor.documentTitle ?? editor.documentPath,
    pluginId: active.pluginId,
    content: editor.content,
    editable: editor.editable,
    mode: editor.mode,
    savedAt: new Date().toISOString(),
  };
}

function trimSnapshots(snapshots: Record<string, CachedDocument>): Record<string, CachedDocument> {
  const entries = Object.entries(snapshots);
  if (entries.length <= MAX_ENTRIES) return snapshots;
  entries.sort((a, b) => b[1].savedAt.localeCompare(a[1].savedAt));
  return Object.fromEntries(entries.slice(0, MAX_ENTRIES));
}

async function saveDocumentCache(): Promise<void> {
  const snapshot = buildSnapshot();
  if (!snapshot) return;
  if (JSON.stringify(snapshot).length > MAX_CHARS) return;
  const key = cacheKey(snapshot.connectionId, snapshot.cwd);
  const next = trimSnapshots({
    ...useDocumentCacheStore.getState().snapshots,
    [key]: snapshot,
  });
  try {
    await AsyncStorage.setItem(CACHE_KEY, JSON.stringify({ snapshots: next }));
    useDocumentCacheStore.getState().setSnapshots(next);
  } catch {
    // The document still opens normally; the cache is only for startup.
  }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleSave(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void saveDocumentCache();
  }, SAVE_DELAY_MS);
}

/** Flush the document snapshot, e.g. when the app goes to the background. */
export async function flushDocumentCache(): Promise<void> {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  await saveDocumentCache();
}

function isCachedDocument(value: unknown): value is CachedDocument {
  const parsed = value as Partial<CachedDocument> | null;
  return Boolean(
    parsed &&
    typeof parsed.cwd === "string" &&
    typeof parsed.path === "string" &&
    typeof parsed.content === "string" &&
    typeof parsed.pluginId === "string" &&
    typeof parsed.editable === "boolean" &&
    (parsed.mode === "preview" || parsed.mode === "edit"),
  );
}

async function loadDocumentCache(): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as
      | { snapshots?: Record<string, unknown> }
      | Partial<CachedDocument>;
    const snapshots: Record<string, CachedDocument> = {};
    if ("snapshots" in parsed && parsed.snapshots && typeof parsed.snapshots === "object") {
      for (const [key, value] of Object.entries(parsed.snapshots)) {
        if (isCachedDocument(value)) snapshots[key] = value;
      }
    } else if (isCachedDocument(parsed)) {
      // The old single-document cache: adopt it under its own workspace.
      snapshots[cacheKey(parsed.connectionId ?? null, parsed.cwd)] = parsed;
    }
    useDocumentCacheStore.getState().setSnapshots(snapshots);
    restoreCachedDocument();
  } catch {
    // A corrupt cache is ignored.
  }
}

/**
 * Seed the editor with the cached document for the current workspace when no
 * live document is open yet. Returns false when there is no matching cache.
 */
export function restoreCachedDocument(): boolean {
  const snapshots = useDocumentCacheStore.getState().snapshots;
  const editor = useEditorStore.getState();
  if (editor.documentPath) return false;

  const cwd = useSessionStore.getState().cwd;
  const lastCwd = usePreferencesStore.getState().lastCwd;
  const targetCwd = cwd ?? (lastCwd && lastCwd.startsWith("file://") ? lastCwd : null);
  const connectionId = useConnectionStore.getState().activeConnectionId;
  let cache: CachedDocument | undefined;
  if (targetCwd) {
    const sameCwd = Object.values(snapshots).filter((entry) => entry.cwd === targetCwd);
    cache = sameCwd.find((entry) => !connectionId || !entry.connectionId || entry.connectionId === connectionId)
      ?? sameCwd[0];
  } else {
    cache = Object.values(snapshots)
      .sort((a, b) => b.savedAt.localeCompare(a.savedAt))[0];
  }
  if (!cache) return false;
  if (connectionId && cache.connectionId && connectionId !== cache.connectionId) return false;

  useEditorStore.getState().openDocument(cache.path, cache.title, cache.content, cache.editable);
  useEditorStore.getState().setMode(cache.mode);
  useContentStore.getState().openFile(cache.path, cache.pluginId);
  return true;
}

void loadDocumentCache();

useEditorStore.subscribe(
  (state) => ({
    documentPath: state.documentPath,
    externalContentVersion: state.externalContentVersion,
  }),
  () => scheduleSave(),
  {
    equalityFn: (left, right) =>
      left.documentPath === right.documentPath &&
      left.externalContentVersion === right.externalContentVersion,
  },
);
