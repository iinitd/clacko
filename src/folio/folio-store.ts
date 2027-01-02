import { create } from "zustand";
import type { WriterBackend } from "../backend";
import { useConnectionStore } from "../stores/connection-store";
import { loadWebPreview } from "../web-preview/loader";
import type { WebPreviewSnapshot } from "../web-preview/types";
import {
  clientFolioContext,
  ensureFolioCli,
  folioFolderRelative,
  listFolios,
  readFolioManifest,
  type FolioChrome,
  type FolioSummary,
} from "./folio-repo";

// The active Folio is independent of the current bot: the library lives in
// Documents/Folios, and opening one only needs the local workspace root and
// the local backend client.
interface FolioStore {
  cwd: string | null;
  folios: FolioSummary[];
  loaded: boolean;
  activeId: string | null;
  snapshot: WebPreviewSnapshot | null;
  title: string | null;
  chrome: FolioChrome;
  loading: boolean;
  error: string | null;
  refresh: (client: WriterBackend, cwd: string) => Promise<void>;
  open: (cwd: string, folioId: string) => Promise<WebPreviewSnapshot | null>;
  reloadActive: () => Promise<void>;
  close: () => void;
  ensureCli: () => Promise<void>;
  reset: () => void;
}

const EMPTY = {
  cwd: null as string | null,
  folios: [] as FolioSummary[],
  loaded: false,
  activeId: null as string | null,
  snapshot: null as WebPreviewSnapshot | null,
  title: null as string | null,
  chrome: "full" as FolioChrome,
  loading: false,
  error: null as string | null,
};

let activeGeneration = 0;

async function loadSnapshot(
  cwd: string,
  folioId: string,
): Promise<{
  snapshot: WebPreviewSnapshot | null;
  title: string;
  chrome: FolioChrome;
  error: string | null;
}> {
  const client = useConnectionStore.getState().client;
  if (!client) {
    return { snapshot: null, title: folioId, chrome: "full", error: "No active connection." };
  }
  const ctx = clientFolioContext(client, cwd);
  try {
    const [manifest, snapshot] = await Promise.all([
      readFolioManifest(ctx, folioId),
      loadWebPreview(client, cwd, folioFolderRelative(folioId)),
    ]);
    return {
      snapshot,
      title: manifest?.name || snapshot.title || folioId,
      chrome: manifest?.chrome ?? "full",
      error: null,
    };
  } catch (error) {
    let title = folioId;
    let chrome: FolioChrome = "full";
    try {
      const manifest = await readFolioManifest(ctx, folioId);
      title = manifest?.name || folioId;
      chrome = manifest?.chrome ?? chrome;
    } catch {
      // Keep the folder name as a fallback.
    }
    return {
      snapshot: null,
      title,
      chrome,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export const useFolioStore = create<FolioStore>()((set, get) => ({
  ...EMPTY,

  refresh: async (client, cwd) => {
    const existing = get();
    if (existing.cwd !== null && existing.cwd !== cwd) {
      activeGeneration += 1;
      set({ ...EMPTY });
    }
    if (get().cwd !== cwd) set({ cwd });
    try {
      const ctx = clientFolioContext(client, cwd);
      const folios = await listFolios(ctx);
      if (get().cwd !== cwd) return;
      set({
        folios,
        loaded: true,
        error: get().activeId ? get().error : null,
      });
    } catch (error) {
      if (get().cwd !== cwd) return;
      set({
        loaded: true,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  },

  open: async (cwd, folioId) => {
    if (get().cwd !== null && get().cwd !== cwd) {
      activeGeneration += 1;
      set({ ...EMPTY, cwd });
    }
    const generation = ++activeGeneration;
    set({
      cwd,
      activeId: folioId,
      title: get().folios.find((entry) => entry.id === folioId)?.name ?? folioId,
      snapshot: null,
      chrome: "full",
      loading: true,
      error: null,
    });
    const loaded = await loadSnapshot(cwd, folioId);
    if (
      generation !== activeGeneration ||
      get().activeId !== folioId ||
      get().cwd !== cwd
    ) {
      return get().snapshot;
    }
    set({
      cwd,
      activeId: folioId,
      snapshot: loaded.snapshot,
      title: loaded.title,
      chrome: loaded.chrome,
      loading: false,
      error: loaded.error,
    });
    return loaded.snapshot;
  },

  reloadActive: async () => {
    const { activeId, cwd, loading } = get();
    if (!activeId || !cwd || loading) return;
    const generation = ++activeGeneration;
    const loaded = await loadSnapshot(cwd, activeId);
    if (
      generation !== activeGeneration ||
      get().activeId !== activeId ||
      get().cwd !== cwd
    ) return;
    const current = get().snapshot;
    if (
      current?.fingerprint === loaded.snapshot?.fingerprint &&
      current?.title === loaded.snapshot?.title &&
      get().title === loaded.title &&
      get().chrome === loaded.chrome &&
      get().error === loaded.error
    ) {
      return;
    }
    set({
      snapshot: loaded.snapshot,
      title: loaded.title,
      chrome: loaded.chrome,
      error: loaded.error,
      loading: false,
    });
  },

  close: () => {
    activeGeneration += 1;
    set({
      activeId: null,
      snapshot: null,
      title: null,
      chrome: "full",
      loading: false,
      error: null,
    });
  },

  ensureCli: async () => {
    const { cwd } = get();
    const client = useConnectionStore.getState().client;
    if (!client || !cwd) return;
    await ensureFolioCli(clientFolioContext(client, cwd)).catch(() => {});
  },

  reset: () => {
    activeGeneration += 1;
    set({ ...EMPTY });
  },
}));
