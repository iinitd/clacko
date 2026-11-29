import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { useContentStore } from "../content/content-store";
import { useEditorStore } from "./editor-store";
import { useConnectionStore } from "./connection-store";
import { usePreferencesStore } from "./preferences-store";
import { useSessionStore } from "./session-store";

// The last opened document, kept so the reading pane has content immediately on
// launch. It is display-only until the live connection reopens the file; the
// editor state is seeded from it and then replaced by the normal loader.

const CACHE_KEY = "clacko-document-cache";
const MAX_CHARS = 1_200_000;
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
  snapshot: CachedDocument | null;
  setSnapshot: (snapshot: CachedDocument | null) => void;
}

export const useDocumentCacheStore = create<DocumentCacheStore>()((set) => ({
  snapshot: null,
  setSnapshot: (snapshot) => set({ snapshot }),
}));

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

async function saveDocumentCache(): Promise<void> {
  const snapshot = buildSnapshot();
  if (!snapshot) return;
  const raw = JSON.stringify(snapshot);
  if (raw.length > MAX_CHARS) return;
  try {
    await AsyncStorage.setItem(CACHE_KEY, raw);
    useDocumentCacheStore.getState().setSnapshot(snapshot);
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

async function loadDocumentCache(): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<CachedDocument>;
    if (
      typeof parsed.cwd !== "string" ||
      typeof parsed.path !== "string" ||
      typeof parsed.content !== "string" ||
      typeof parsed.pluginId !== "string" ||
      typeof parsed.editable !== "boolean" ||
      (parsed.mode !== "preview" && parsed.mode !== "edit")
    ) return;
    useDocumentCacheStore.getState().setSnapshot({
      ...(parsed as CachedDocument),
      cwd: parsed.cwd,
    });
    restoreCachedDocument();
  } catch {
    // A corrupt cache is ignored.
  }
}

/**
 * Seed the editor with the cached document when no live document is open yet.
 * Returns false when the cache belongs to a different workspace/connection.
 */
export function restoreCachedDocument(): boolean {
  const cache = useDocumentCacheStore.getState().snapshot;
  if (!cache) return false;
  const editor = useEditorStore.getState();
  if (editor.documentPath) return false;

  const cwd = useSessionStore.getState().cwd;
  const lastCwd = usePreferencesStore.getState().lastCwd;
  if (cwd && cache.cwd !== cwd) return false;
  if (!cwd && lastCwd && lastCwd.startsWith("file://") && cache.cwd !== lastCwd) {
    return false;
  }
  const connectionId = useConnectionStore.getState().activeConnectionId;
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
