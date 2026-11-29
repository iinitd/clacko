import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";
import { create } from "zustand";
import type { WriterBackend } from "../backend";
import { listLocalDirectory, normalizeLocalCwd } from "../backend/local/files";
import { appWorkspaceRoot } from "../storage/app-paths";
import { useConnectionStore } from "./connection-store";
import { usePreferencesStore } from "./preferences-store";

// A lazily-expanded tree of the workspace's files. Directories are fetched on
// demand via client.listDirectory(cwd, relativePath) the first time they're
// opened; the root ("") is loaded when the session mounts.
export interface FileNode {
  name: string;
  path: string; // relative to cwd
  kind: "file" | "directory";
  size: number;
  // For directories:
  expanded?: boolean;
  loaded?: boolean;
  loading?: boolean;
  children?: FileNode[];
}

interface FilesStore {
  cwd: string | null;
  root: FileNode[];
  rootLoading: boolean;
  error: string | null;
  // Last loaded tree, shown while the connection is still restoring. It is
  // read-only until the live root arrives.
  previewCwd: string | null;
  previewRoot: FileNode[];
  previewConnectionId: string | null;
  // Bumped when something outside the file sheet changes the workspace (a
  // document imported from another app), so an open sheet re-lists itself.
  refreshSignal: number;

  bumpRefreshSignal: () => void;
  loadRoot: (cwd: string) => Promise<void>;
  toggleDirectory: (path: string) => Promise<void>;
  refreshVisibleDirectories: () => Promise<void>;
  // Expand every ancestor directory of `filePath` so it becomes visible in the
  // tree. Fetches children on demand, shallowest ancestor first. No-op for
  // root-level files / when nothing is open.
  expandToFile: (filePath: string) => Promise<void>;
  reset: () => void;
}

let filesGeneration = 0;

function getClient(): WriterBackend {
  const client = useConnectionStore.getState().client;
  if (!client) throw new Error("Not connected to backend");
  return client;
}

// Directories first, then files; each alphabetical. Hidden dotfiles sink below.
function sortNodes(nodes: FileNode[]): FileNode[] {
  return [...nodes].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "directory" ? -1 : 1;
    const aHidden = a.name.startsWith(".");
    const bHidden = b.name.startsWith(".");
    if (aHidden !== bHidden) return aHidden ? 1 : -1;
    return a.name.localeCompare(b.name);
  });
}

async function fetchDir(client: WriterBackend, cwd: string, path: string): Promise<FileNode[]> {
  const dir = await client.listDirectory(cwd, path);
  const nodes: FileNode[] = dir.entries.map((e) => ({
    name: e.name,
    path: e.path,
    kind: e.kind,
    size: e.size,
    ...(e.kind === "directory"
      ? { expanded: false, loaded: false, loading: false, children: [] }
      : {}),
  }));
  return sortNodes(nodes);
}

// Return a new tree with `updater` applied to the node at `targetPath`.
function updateNode(
  nodes: FileNode[],
  targetPath: string,
  updater: (node: FileNode) => FileNode,
): FileNode[] {
  return nodes.map((node) => {
    if (node.path === targetPath) return updater(node);
    if (node.children && node.children.length > 0) {
      return { ...node, children: updateNode(node.children, targetPath, updater) };
    }
    return node;
  });
}

function findNode(nodes: FileNode[], targetPath: string): FileNode | null {
  for (const node of nodes) {
    if (node.path === targetPath) return node;
    if (node.children) {
      const found = findNode(node.children, targetPath);
      if (found) return found;
    }
  }
  return null;
}

function collectExpandedDirectoryPaths(nodes: FileNode[]): string[] {
  const paths: string[] = [];
  for (const node of nodes) {
    if (node.kind !== "directory") continue;
    if (node.expanded) paths.push(node.path);
    if (node.children && node.children.length > 0) {
      paths.push(...collectExpandedDirectoryPaths(node.children));
    }
  }
  return paths;
}

function fileTreesEqual(left: FileNode[], right: FileNode[]): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index++) {
    const a = left[index]!;
    const b = right[index]!;
    if (
      a.name !== b.name ||
      a.path !== b.path ||
      a.kind !== b.kind ||
      a.size !== b.size ||
      Boolean(a.expanded) !== Boolean(b.expanded) ||
      Boolean(a.loaded) !== Boolean(b.loaded) ||
      Boolean(a.loading) !== Boolean(b.loading)
    ) {
      return false;
    }
    if (!fileTreesEqual(a.children ?? [], b.children ?? [])) return false;
  }
  return true;
}

export const useFilesStore = create<FilesStore>()((set, get) => ({
  cwd: null,
  root: [],
  rootLoading: false,
  error: null,
  previewCwd: null,
  previewRoot: [],
  previewConnectionId: null,
  refreshSignal: 0,

  bumpRefreshSignal: () => set((state) => ({ refreshSignal: state.refreshSignal + 1 })),

  loadRoot: async (cwd: string) => {
    const generation = ++filesGeneration;
    const client = useConnectionStore.getState().client;
    const isCurrent = () => generation === filesGeneration && get().cwd === cwd && useConnectionStore.getState().client === client;
    set({ cwd, rootLoading: true, error: null, root: [] });
    try {
      if (!client) throw new Error("Not connected to backend");
      const nodes = await fetchDir(client, cwd, "");
      // A workspace switch may have started another load while this request
      // was in flight. Never let the older response replace the new tree.
      if (!isCurrent()) return;
      set({ root: nodes, rootLoading: false });
      // Await the first root snapshot: the next launch should have something to
      // show even if the app is killed right after opening.
      await saveFilesPreview(cwd, nodes);
    } catch (err) {
      if (!isCurrent()) return;
      set({
        rootLoading: false,
        error: err instanceof Error ? err.message : "Failed to list directory",
      });
    }
  },

  toggleDirectory: async (path: string) => {
    const { cwd, root } = get();
    if (!cwd) return;
    const client = useConnectionStore.getState().client;
    if (!client) return;
    const generation = filesGeneration;
    const isCurrent = () => generation === filesGeneration && get().cwd === cwd && useConnectionStore.getState().client === client;
    const node = findNode(root, path);
    if (!node || node.kind !== "directory") return;

    // Collapse if already expanded.
    if (node.expanded) {
      set({ root: updateNode(get().root, path, (n) => ({ ...n, expanded: false })) });
      return;
    }

    // Expand; fetch children on first open.
    if (node.loaded) {
      set({ root: updateNode(get().root, path, (n) => ({ ...n, expanded: true })) });
      return;
    }

    set({ root: updateNode(get().root, path, (n) => ({ ...n, loading: true })) });
    try {
      const children = await fetchDir(client, cwd, path);
      if (!isCurrent()) return;
      set({
        root: updateNode(get().root, path, (n) => ({
          ...n,
          children,
          loaded: true,
          loading: false,
          expanded: true,
        })),
      });
    } catch (err) {
      if (!isCurrent()) return;
      set({
        root: updateNode(get().root, path, (n) => ({ ...n, loading: false })),
        error: err instanceof Error ? err.message : "Failed to list directory",
      });
    }
  },

  refreshVisibleDirectories: async () => {
    const { cwd, root, rootLoading } = get();
    if (!cwd || rootLoading) return;
    const client = useConnectionStore.getState().client;
    if (!client) return;
    const generation = filesGeneration;
    const isCurrent = () => generation === filesGeneration && get().cwd === cwd && useConnectionStore.getState().client === client;

    try {
      const nextRoot = await fetchDir(client, cwd, "");
      if (!isCurrent()) return;
      const expandedDirs = collectExpandedDirectoryPaths(root);
      let refreshedRoot = nextRoot;

      for (const dirPath of expandedDirs) {
        const existing = findNode(root, dirPath);
        const nextDirNode = findNode(refreshedRoot, dirPath);
        if (!existing || existing.kind !== "directory" || !nextDirNode || nextDirNode.kind !== "directory") {
          continue;
        }

        try {
          const children = await fetchDir(client, cwd, dirPath);
          if (!isCurrent()) return;
          refreshedRoot = updateNode(refreshedRoot, dirPath, (node) => ({
            ...node,
            expanded: true,
            loaded: true,
            loading: false,
            children,
          }));
        } catch {
          if (!isCurrent()) return;
          refreshedRoot = updateNode(refreshedRoot, dirPath, (node) => ({
            ...node,
            expanded: true,
            loaded: existing.loaded,
            loading: false,
            children: existing.children ?? [],
          }));
        }
      }

      const current = get();
      if (!isCurrent()) return;
      // A user may expand/collapse a directory while the refresh RPCs are in
      // flight. Do not overwrite that newer interaction with this old snapshot.
      if (current.root !== root) return;
      const unchanged = fileTreesEqual(current.root, refreshedRoot);
      if (unchanged && current.error === null) return;
      set({ root: unchanged ? current.root : refreshedRoot, error: null });
    } catch (err) {
      if (!isCurrent()) return;
      const message = err instanceof Error ? err.message : "Failed to refresh directory tree";
      if (get().error !== message) set({ error: message });
    }
  },

  reset: () => {
    filesGeneration++;
    set({ cwd: null, root: [], rootLoading: false, error: null });
  },

  expandToFile: async (filePath: string) => {
    const { cwd } = get();
    if (!cwd || !filePath) return;
    const client = useConnectionStore.getState().client;
    if (!client) return;
    const generation = filesGeneration;
    const isCurrent = () => generation === filesGeneration && get().cwd === cwd && useConnectionStore.getState().client === client;

    // Build the list of ancestor directory paths from the file's relative path,
    // shallowest first: "a/b/c.md" → ["a", "a/b"]. Paths are cwd-relative and
    // POSIX-separated (matching what the daemon returns).
    const parts = filePath.split("/").filter(Boolean);
    if (parts.length <= 1) return; // root-level file: nothing to expand
    const ancestors: string[] = [];
    for (let i = 1; i < parts.length; i++) {
      ancestors.push(parts.slice(0, i).join("/"));
    }

    // Expand each ancestor in order, fetching children when not yet loaded, so
    // deeper directories exist in the tree by the time we reach them.
    for (const dirPath of ancestors) {
      if (!isCurrent()) return;
      const node = findNode(get().root, dirPath);
      if (!node || node.kind !== "directory") continue;
      if (node.expanded && node.loaded) continue;

      if (node.loaded) {
        set({ root: updateNode(get().root, dirPath, (n) => ({ ...n, expanded: true })) });
        continue;
      }

      set({ root: updateNode(get().root, dirPath, (n) => ({ ...n, loading: true })) });
      try {
        const children = await fetchDir(client, cwd, dirPath);
        if (!isCurrent()) return;
        set({
          root: updateNode(get().root, dirPath, (n) => ({
            ...n,
            children,
            loaded: true,
            loading: false,
            expanded: true,
          })),
        });
      } catch {
        if (!isCurrent()) return;
        set({ root: updateNode(get().root, dirPath, (n) => ({ ...n, loading: false })) });
        return;
      }
    }
  },
}));

// Read a text file's contents from the workspace and decode to a string.
export async function readWorkspaceTextFile(
  cwd: string,
  path: string,
): Promise<string> {
  const client = getClient();
  const result = await client.readFile(cwd, path);
  return new TextDecoder("utf-8").decode(result.bytes);
}


/** Cached direct children for a folder, used by the mobile Files sheet. */
export function previewDirectoryEntries(
  cwd: string,
  path: string,
): Array<{ name: string; path: string; kind: "file" | "directory" }> | null {
  const { previewCwd, previewRoot } = useFilesStore.getState();
  if (!previewCwd || previewCwd !== cwd) return null;
  const nodes = path ? findNode(previewRoot, path)?.children : previewRoot;
  if (!nodes) return null;
  return nodes.map((node) => ({ name: node.name, path: node.path, kind: node.kind }));
}

// --- Startup preview ---------------------------------------------------------

const FILES_CACHE_KEY = "clacko-files-cache";
const FILES_CACHE_MAX_CHARS = 400_000;
let previewTimer: ReturnType<typeof setTimeout> | null = null;

function previewNodes(nodes: FileNode[]): FileNode[] {
  return nodes.map((node) => ({
    ...node,
    loading: false,
    children: node.children ? previewNodes(node.children) : undefined,
  }));
}

async function saveFilesPreview(cwd: string, root: FileNode[]): Promise<void> {
  if (!cwd || root.length === 0) return;
  // Only the top level is needed to make the sidebar non-empty on launch.
  // Storing expanded children made large workspaces exceed the size cap and
  // silently skip the cache entirely.
  const payload = {
    connectionId: useConnectionStore.getState().activeConnectionId,
    cwd,
    root: previewNodes(root.map(({ children: _children, ...node }) => node)),
  };
  const raw = JSON.stringify(payload);
  if (raw.length > FILES_CACHE_MAX_CHARS) return;
  try {
    await AsyncStorage.setItem(FILES_CACHE_KEY, raw);
  } catch {
    // The preview is an optimization; a failed write is harmless.
  }
}

function schedulePreviewSave(cwd: string, root: FileNode[]): void {
  if (previewTimer) clearTimeout(previewTimer);
  previewTimer = setTimeout(() => {
    previewTimer = null;
    void saveFilesPreview(cwd, root);
  }, 1_000);
}

/** Flush the file-tree preview, e.g. when the app goes to the background. */
export async function flushFilesPreview(): Promise<void> {
  if (previewTimer) {
    clearTimeout(previewTimer);
    previewTimer = null;
  }
  const { cwd, root } = useFilesStore.getState();
  await saveFilesPreview(cwd ?? "", root);
}

useFilesStore.subscribe((state, previous) => {
  if (state.root !== previous.root && state.cwd && !state.rootLoading) {
    schedulePreviewSave(state.cwd, state.root);
  }
});

void (async () => {
  try {
    const raw = await AsyncStorage.getItem(FILES_CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as {
      connectionId?: string | null;
      cwd?: unknown;
      root?: unknown;
    };
    if (
      typeof parsed.cwd !== "string" ||
      !Array.isArray(parsed.root)
    ) return;
    useFilesStore.setState({
      previewCwd: parsed.cwd,
      previewRoot: previewNodes(parsed.root as FileNode[]),
      previewConnectionId: typeof parsed.connectionId === "string" ? parsed.connectionId : null,
    });
  } catch {
    // A corrupt preview is ignored; the live tree will load normally.
  }
})();


// The local harness can list its own files without waiting for a connection.
// Seed the preview from the remembered workspace when the AsyncStorage snapshot
// is missing, which is the first launch after this feature ships.
function hasLocalConnection(): boolean {
  const state = useConnectionStore.getState();
  return state.savedConnections.some((entry) => entry.mode === "local") ||
    state.connections.some((entry) => entry.mode === "local");
}

async function seedLocalPreview(): Promise<void> {
  if (Platform.OS === "web") return;
  if (useFilesStore.getState().previewRoot.length > 0) return;
  if (!hasLocalConnection()) return;
  const lastCwd = usePreferencesStore.getState().lastCwd;
  const candidates = lastCwd.startsWith("file://")
    ? [lastCwd, appWorkspaceRoot()]
    : [appWorkspaceRoot()];
  for (const candidate of candidates) {
    try {
      const cwd = normalizeLocalCwd(candidate);
      const directory = await listLocalDirectory(cwd, "");
      const nodes: FileNode[] = sortNodes(directory.entries.map((entry) => ({
        name: entry.name,
        path: entry.path,
        kind: entry.kind,
        size: entry.size,
        ...(entry.kind === "directory"
          ? { expanded: false, loaded: false, loading: false, children: [] }
          : {}),
      })));
      if (nodes.length === 0) continue;
      useFilesStore.setState({ previewCwd: cwd, previewRoot: nodes, previewConnectionId: null });
      return;
    } catch {
      // Try the workspace root before giving up.
    }
  }
}

void seedLocalPreview();
let lastSeededCwd = usePreferencesStore.getState().lastCwd;
usePreferencesStore.subscribe((state) => {
  if (state.lastCwd === lastSeededCwd) return;
  lastSeededCwd = state.lastCwd;
  void seedLocalPreview();
});


useConnectionStore.subscribe((state) => {
  if (state.savedConnections.length === 0 && state.connections.length === 0) return;
  void seedLocalPreview();
});
