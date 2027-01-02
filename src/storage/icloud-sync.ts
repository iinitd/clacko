import { Platform } from "react-native";
import {
  copyAsync,
  deleteAsync,
  getInfoAsync,
  makeDirectoryAsync,
  readAsStringAsync,
  readDirectoryAsync,
  writeAsStringAsync,
} from "./synced-fs";
import {
  ensureICloudFileDownloaded,
  getICloudStatus,
  type ICloudStatus,
} from "../../modules/clacko-icloud";
import { setSyncedFsRoots } from "./synced-fs";
import {
  appDataRoot,
  appWorkspaceRoot,
  deviceWorkspaceRoot,
  hasSyncedStorageRoots,
  setSyncedStorageRoots,
} from "./app-paths";

const SYNC_CONFIG_FILE = "icloud-sync.json";
const SYNCED_STATE_FOLDERS = ["memory", "sessions", "clacko-core"] as const;

function syncConfigUri(): string {
  return `${appDataRoot()}/config/${SYNC_CONFIG_FILE}`;
}

function trimSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

let activeContainerPath: string | null = null;
let syncEnabledThisProcess = false;

export function isICloudSyncActive(): boolean {
  return syncEnabledThisProcess && hasSyncedStorageRoots();
}

export function isICloudSyncConfigured(): boolean {
  return syncEnabledThisProcess;
}

export async function readICloudSyncEnabled(): Promise<boolean> {
  try {
    const raw = await readAsStringAsync(syncConfigUri(), { encoding: "utf8" });
    const parsed = JSON.parse(raw) as { enabled?: unknown };
    return parsed.enabled === true;
  } catch {
    return false;
  }
}

async function writeICloudSyncEnabled(enabled: boolean): Promise<void> {
  const uri = syncConfigUri();
  const directory = uri.slice(0, uri.lastIndexOf("/"));
  const info = await getInfoAsync(directory).catch(() => ({ exists: false } as const));
  if (!info.exists) await makeDirectoryAsync(directory, { intermediates: true });
  await writeAsStringAsync(uri, JSON.stringify({ enabled }, null, 2));
}

async function relativeToContainer(uri: string): Promise<string | null> {
  if (!activeContainerPath) return null;
  const root = trimSlash(activeContainerPath);
  const normalized = trimSlash(uri);
  if (normalized === root) return "";
  if (!normalized.startsWith(`${root}/`)) return null;
  return normalized.slice(root.length + 1);
}

/**
 * Waits for an iCloud placeholder to download before a read. Local paths are a
 * no-op, so every caller can invoke this unconditionally.
 */
export async function ensureSyncedPathReady(uri: string, timeoutMs = 15_000): Promise<void> {
  if (!isICloudSyncActive()) return;
  const relative = await relativeToContainer(uri);
  if (!relative) return;
  await ensureICloudFileDownloaded(relative, timeoutMs);
}

async function walkFiles(uri: string, found: string[]): Promise<void> {
  const info = await getInfoAsync(uri).catch(() => ({ exists: false } as const));
  if (!info.exists) return;
  if (!info.isDirectory) {
    found.push(uri);
    return;
  }
  const names = await readDirectoryAsync(uri).catch(() => [] as string[]);
  for (const name of names) {
    if (name === ".DS_Store") continue;
    await walkFiles(`${trimSlash(uri)}/${name}`, found);
  }
}

async function warmSyncedStateFiles(stateRoot: string): Promise<void> {
  const files: string[] = [];
  for (const folder of SYNCED_STATE_FOLDERS) {
    await walkFiles(`${stateRoot}/${folder}`, files);
  }
  // Download in a bounded parallel burst; failures leave the file to be
  // fetched on demand later instead of blocking startup.
  const queue = [...files];
  const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
    while (queue.length > 0) {
      const uri = queue.shift()!;
      const relative = await relativeToContainer(uri);
      if (relative) await ensureICloudFileDownloaded(relative, 15_000);
    }
  });
  await Promise.allSettled(workers);
}

/**
 * Resolves the workspace and synced-state roots once at startup. When sync is
 * enabled but iCloud is unavailable the app falls back to local storage.
 */
export async function initializeStorageRoots(): Promise<void> {
  if (Platform.OS === "web") {
    syncEnabledThisProcess = false;
    setSyncedStorageRoots(null);
    return;
  }
  const enabled = await readICloudSyncEnabled();
  if (!enabled) {
    syncEnabledThisProcess = false;
    activeContainerPath = null;
    setSyncedStorageRoots(null);
    return;
  }
  const status = await getICloudStatus(true);
  if (!status.available || !status.workspaceUri || !status.stateUri) {
    syncEnabledThisProcess = false;
    activeContainerPath = null;
    setSyncedStorageRoots(null);
    return;
  }
  syncEnabledThisProcess = true;
  activeContainerPath = status.containerUri ? trimSlash(status.containerUri) : null;
  setSyncedFsRoots([status.containerUri]);
  const workspaceRoot = trimSlash(status.workspaceUri);
  const stateRoot = trimSlash(status.stateUri);
  setSyncedStorageRoots({ workspaceRoot, stateRoot });
  await warmSyncedStateFiles(stateRoot);
}

async function directoryHasContent(uri: string): Promise<boolean> {
  const info = await getInfoAsync(uri).catch(() => ({ exists: false } as const));
  if (!info.exists || !info.isDirectory) return false;
  const names = await readDirectoryAsync(uri).catch(() => [] as string[]);
  return names.some((name) => name !== ".DS_Store");
}

async function copyTree(
  source: string,
  destination: string,
  options: { skipExisting: boolean },
): Promise<void> {
  const info = await getInfoAsync(source).catch(() => ({ exists: false } as const));
  if (!info.exists) return;
  if (info.isDirectory) {
    await makeDirectoryAsync(destination, { intermediates: true });
    const names = await readDirectoryAsync(source).catch(() => [] as string[]);
    for (const name of names) {
      if (name === ".DS_Store") continue;
      await copyTree(`${trimSlash(source)}/${name}`, `${trimSlash(destination)}/${name}`, options);
    }
    return;
  }
  const existing = await getInfoAsync(destination).catch(() => ({ exists: false } as const));
  if (existing.exists) {
    if (options.skipExisting) return;
    await deleteAsync(destination, { idempotent: true });
  }
  const parent = destination.slice(0, destination.lastIndexOf("/"));
  if (parent) {
    const parentInfo = await getInfoAsync(parent).catch(() => ({ exists: false } as const));
    if (!parentInfo.exists) await makeDirectoryAsync(parent, { intermediates: true });
  }
  await copyAsync({ from: source, to: destination });
}

async function copyLocalState(
  localDataRoot: string,
  cloudStateRoot: string,
  options: { skipExisting: boolean },
): Promise<void> {
  for (const folder of SYNCED_STATE_FOLDERS) {
    await copyTree(
      `${localDataRoot}/${folder}`,
      `${cloudStateRoot}/${folder}`,
      options,
    );
  }
}

export type ICloudSyncMigrationMode = "copyLocal" | "mergeLocal" | "useCloud";

export type ICloudSyncInspection =
  | { available: false; status: ICloudStatus }
  | {
      available: true;
      status: ICloudStatus;
      cloudHasContent: boolean;
      localHasContent: boolean;
      cloudWorkspacePath: string;
      cloudStatePath: string;
    };

/** Checks whether enabling sync needs a copy, a merge, or can just switch roots. */
export async function inspectICloudSync(): Promise<ICloudSyncInspection> {
  const status = await getICloudStatus(true);
  if (!status.available || !status.workspaceUri || !status.stateUri) {
    return { available: false, status };
  }
  setSyncedFsRoots([status.containerUri]);
  const localWorkspace = deviceWorkspaceRoot();
  const localData = appDataRoot();
  const cloudWorkspace = trimSlash(status.workspaceUri);
  const cloudState = trimSlash(status.stateUri);

  let cloudHasContent = await directoryHasContent(cloudWorkspace);
  if (!cloudHasContent) {
    for (const folder of SYNCED_STATE_FOLDERS) {
      if (await directoryHasContent(`${cloudState}/${folder}`)) {
        cloudHasContent = true;
        break;
      }
    }
  }
  let localHasContent = await directoryHasContent(localWorkspace);
  if (!localHasContent) {
    for (const folder of SYNCED_STATE_FOLDERS) {
      if (await directoryHasContent(`${localData}/${folder}`)) {
        localHasContent = true;
        break;
      }
    }
  }
  return {
    available: true,
    status,
    cloudHasContent,
    localHasContent,
    cloudWorkspacePath: cloudWorkspace,
    cloudStatePath: cloudState,
  };
}

function remapWorkspacePath(value: string, fromRoot: string, toRoot: string): string {
  const from = trimSlash(fromRoot);
  const to = trimSlash(toRoot);
  if (value === from) return to;
  if (value.startsWith(`${from}/`)) return `${to}${value.slice(from.length)}`;
  return value;
}

function remapPathKey(key: string, fromRoot: string, toRoot: string): string {
  const from = trimSlash(fromRoot);
  const to = trimSlash(toRoot);
  if (key === from) return to;
  if (key.startsWith(`${from}/`) || key.startsWith(`${from}::`)) {
    return `${to}${key.slice(from.length)}`;
  }
  if (key === `cwd:${from}`) return `cwd:${to}`;
  if (key.startsWith(`cwd:${from}/`)) return `cwd:${to}${key.slice(3 + from.length)}`;
  return key;
}

function remapMap<T>(
  record: Record<string, T>,
  fromRoot: string,
  toRoot: string,
): Record<string, T> {
  const next: Record<string, T> = {};
  for (const [key, value] of Object.entries(record)) {
    next[remapPathKey(key, fromRoot, toRoot)] = value;
  }
  return next;
}

function remapPrefixKey(key: string, fromRoot: string, toRoot: string): string {
  const from = trimSlash(fromRoot);
  const to = trimSlash(toRoot);
  const index = key.indexOf(from);
  if (index < 0) return key;
  const before = key.slice(0, index);
  const after = key.slice(index + from.length);
  if (after !== "" && !after.startsWith("/")) return key;
  if (before !== "" && !before.endsWith(":") && !before.endsWith(":")) return key;
  return `${before}${to}${after}`;
}

/** Rewrites local workspace paths in preferences when the workspace root moves. */
async function remapPreferencesForRoot(fromRoot: string, toRoot: string): Promise<void> {
  const { usePreferencesStore } = await import("../stores/preferences-store");
  const { flushPersistedState } = await import("../stores/persist-storage");

  const remapSlice = <T extends {
    lastCwd: string;
    lastDocumentByCwd: Record<string, string>;
    lastFolioByCwd: Record<string, string>;
    scrollByDocument: Record<string, number>;
    agentIdByWorkspaceKey: Record<string, string>;
    recentWorkspaces: Array<{ cwd: string }>;
    recentSessions: Array<{ cwd: string }>;
  }>(slice: T): T => ({
    ...slice,
    lastCwd: remapWorkspacePath(slice.lastCwd, fromRoot, toRoot),
    lastDocumentByCwd: remapMap(slice.lastDocumentByCwd ?? {}, fromRoot, toRoot),
    lastFolioByCwd: remapMap(slice.lastFolioByCwd ?? {}, fromRoot, toRoot),
    scrollByDocument: remapMap(slice.scrollByDocument ?? {}, fromRoot, toRoot),
    agentIdByWorkspaceKey: remapMap(slice.agentIdByWorkspaceKey ?? {}, fromRoot, toRoot),
    recentWorkspaces: (slice.recentWorkspaces ?? []).map((item) => ({
      ...item,
      cwd: remapWorkspacePath(item.cwd, fromRoot, toRoot),
    })),
    recentSessions: (slice.recentSessions ?? []).map((item) => ({
      ...item,
      cwd: remapWorkspacePath(item.cwd, fromRoot, toRoot),
    })),
  });

  usePreferencesStore.setState((state) => {
    const active = remapSlice(state as unknown as Parameters<typeof remapSlice>[0]) as Pick<
      typeof state,
      | "lastCwd"
      | "lastDocumentByCwd"
      | "lastFolioByCwd"
      | "scrollByDocument"
      | "agentIdByWorkspaceKey"
      | "recentWorkspaces"
      | "recentSessions"
    >;
    const preferencesByBackend: typeof state.preferencesByBackend = {};
    for (const [key, slice] of Object.entries(state.preferencesByBackend)) {
      preferencesByBackend[key] = remapSlice(slice);
    }
    const hiddenWorkspaces: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(state.hiddenWorkspaces ?? {})) {
      hiddenWorkspaces[remapPrefixKey(key, fromRoot, toRoot)] = value;
    }
    return { ...active, preferencesByBackend, hiddenWorkspaces };
  });
  const { useWorkspaceStore } = await import("../stores/workspace-store");
  useWorkspaceStore.setState((state) => {
    const workspaces: typeof state.workspaces = {};
    for (const [key, value] of Object.entries(state.workspaces)) {
      workspaces[remapPrefixKey(key, fromRoot, toRoot)] = value;
    }
    return { workspaces };
  });
  // Persist immediately so killing the app right after the toggle keeps the
  // remapped session lookup.
  await flushPersistedState();
}

/** Copies local data into iCloud as needed, then turns sync on for next launch. */
export async function enableICloudSync(mode: ICloudSyncMigrationMode): Promise<void> {
  const inspection = await inspectICloudSync();
  if (!inspection.available) {
    throw new Error(`iCloud is unavailable (${inspection.status.reason ?? "unknown"}).`);
  }
  const localWorkspace = deviceWorkspaceRoot();
  const localData = appDataRoot();
  await makeDirectoryAsync(inspection.cloudWorkspacePath, { intermediates: true });
  await makeDirectoryAsync(inspection.cloudStatePath, { intermediates: true });
  if (mode === "copyLocal") {
    await copyTree(localWorkspace, inspection.cloudWorkspacePath, { skipExisting: false });
    await copyLocalState(localData, inspection.cloudStatePath, { skipExisting: false });
  } else if (mode === "mergeLocal") {
    await copyTree(localWorkspace, inspection.cloudWorkspacePath, { skipExisting: true });
    await copyLocalState(localData, inspection.cloudStatePath, { skipExisting: true });
  }
  await writeICloudSyncEnabled(true);
  await remapPreferencesForRoot(localWorkspace, inspection.cloudWorkspacePath);
}

/** Turns sync off for next launch. Local and iCloud data both stay untouched. */
export async function disableICloudSync(): Promise<void> {
  const status = await getICloudStatus(true);
  if (status.available) setSyncedFsRoots([status.containerUri]);
  const cloudWorkspace = status.available ? trimSlash(status.workspaceUri ?? "") || null : null;
  await writeICloudSyncEnabled(false);
  if (cloudWorkspace) {
    await remapPreferencesForRoot(cloudWorkspace, deviceWorkspaceRoot());
  }
}

export function currentWorkspaceRoot(): string {
  return appWorkspaceRoot();
}
