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
  prepareICloudContainerDownload,
  subscribeICloudDownloadProgress,
  type ICloudStatus,
} from "../../modules/clacko-icloud";
import {
  appCacheRoot,
  appDataRoot,
  deviceWorkspaceRoot,
  setSyncedStorageRoots,
} from "./app-paths";
import { setSyncedFsRoots } from "./synced-fs";
import {
  cleanupLegacyStorage,
  PERSISTED_PREFERENCE_KEYS,
  PERSISTED_WORKSPACE_KEYS,
} from "./cleanup-storage";

const SYNC_CONFIG_FILE = "icloud-sync.json";
const IGNORED_ROOT_NAMES = new Set(["Inbox", ".last-import", ".DS_Store"]);

export interface ICloudSyncRecord {
  at: string;
  workspaceFiles: number;
  stateFiles: number;
}

export interface ICloudDownloadRecord extends ICloudSyncRecord {
  id: string;
  lastAppliedAt?: string;
}

export interface ICloudDownloadRecordView extends ICloudDownloadRecord {
  staged: boolean;
}

export interface ICloudSyncConfig {
  mode?: "manual";
  /** Legacy live-sync flag. Read only to migrate back to local roots once. */
  enabled?: boolean;
  uploads?: ICloudSyncRecord[];
  downloads?: ICloudDownloadRecord[];
  lastSyncAt?: string;
  lastDownloadAt?: string;
  lastApplyAt?: string;
  legacyMigratedAt?: string;
}

const MAX_SYNC_RECORDS = 10;

function normalizeSyncRecords(config: ICloudSyncConfig): ICloudSyncConfig {
  const uploads = config.uploads ?? (config.lastSyncAt
    ? [{ at: config.lastSyncAt, workspaceFiles: 0, stateFiles: 0 }]
    : []);
  const downloads = (config.downloads ?? (config.lastDownloadAt
    ? [{
        id: `legacy-${config.lastDownloadAt}`,
        at: config.lastDownloadAt,
        workspaceFiles: 0,
        stateFiles: 0,
        ...(config.lastApplyAt ? { lastAppliedAt: config.lastApplyAt } : {}),
      }]
    : [])).map((record) => {
    const raw = record as ICloudDownloadRecord & { appliedAt?: string };
    const lastAppliedAt = raw.lastAppliedAt ?? raw.appliedAt;
    const normalized: ICloudDownloadRecord = {
      id: raw.id || `legacy-${raw.at}`,
      at: raw.at,
      workspaceFiles: raw.workspaceFiles,
      stateFiles: raw.stateFiles,
      ...(lastAppliedAt ? { lastAppliedAt } : {}),
    };
    return normalized;
  });
  return { ...config, uploads, downloads };
}

function appendRecord<T>(records: T[] | undefined, record: T): T[] {
  return [record, ...(records ?? [])].slice(0, MAX_SYNC_RECORDS);
}

function syncConfigUri(): string {
  return `${appDataRoot()}/config/${SYNC_CONFIG_FILE}`;
}

function trimSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

let activeContainerPath: string | null = null;
let registeredContainerUri: string | null = null;

export async function readICloudSyncConfig(): Promise<ICloudSyncConfig> {
  try {
    const raw = await readAsStringAsync(syncConfigUri(), { encoding: "utf8" });
    const parsed = JSON.parse(raw) as ICloudSyncConfig;
    return parsed && typeof parsed === "object" ? normalizeSyncRecords(parsed) : { uploads: [], downloads: [] };
  } catch {
    return { uploads: [], downloads: [] };
  }
}

async function writeICloudSyncConfig(config: ICloudSyncConfig): Promise<void> {
  const uri = syncConfigUri();
  const directory = uri.slice(0, uri.lastIndexOf("/"));
  const info = await getInfoAsync(directory).catch(() => ({ exists: false } as const));
  if (!info.exists) await makeDirectoryAsync(directory, { intermediates: true });
  await writeAsStringAsync(uri, JSON.stringify(config, null, 2));
}

function registerContainer(status: ICloudStatus): void {
  if (!status.available) return;
  registeredContainerUri = status.containerUri ? trimSlash(status.containerUri) : null;
  activeContainerPath = registeredContainerUri;
  setSyncedFsRoots([status.containerUri]);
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
 * Waits for a placeholder inside the iCloud container to download before a
 * read. Local paths are a no-op, so callers can invoke this unconditionally.
 */
export async function ensureSyncedPathReady(uri: string, timeoutMs = 15_000): Promise<void> {
  if (!activeContainerPath) return;
  const relative = await relativeToContainer(uri);
  if (!relative) return;
  await ensureICloudFileDownloaded(relative, timeoutMs);
}

function isIgnoredName(name: string, isRoot: boolean): boolean {
  if (name === ".DS_Store") return true;
  return isRoot && IGNORED_ROOT_NAMES.has(name);
}

async function listNames(uri: string): Promise<string[]> {
  return readDirectoryAsync(uri).catch(() => [] as string[]);
}

async function copyTree(
  source: string,
  destination: string,
  options: { skipExisting: boolean; root?: boolean; onFile?: () => void },
): Promise<number> {
  const info = await getInfoAsync(source).catch(() => ({ exists: false } as const));
  if (!info.exists) return 0;
  if (info.isDirectory) {
    await makeDirectoryAsync(destination, { intermediates: true });
    let count = 0;
    const names = await listNames(source);
    for (const name of names) {
      if (isIgnoredName(name, options.root === true)) continue;
      count += await copyTree(
        `${trimSlash(source)}/${name}`,
        `${trimSlash(destination)}/${name}`,
        { skipExisting: options.skipExisting, onFile: options.onFile },
      );
    }
    return count;
  }
  const existing = await getInfoAsync(destination).catch(() => ({ exists: false } as const));
  if (existing.exists) {
    if (options.skipExisting) return 0;
    await deleteAsync(destination, { idempotent: true });
  }
  const parent = destination.slice(0, destination.lastIndexOf("/"));
  if (parent) {
    const parentInfo = await getInfoAsync(parent).catch(() => ({ exists: false } as const));
    if (!parentInfo.exists) await makeDirectoryAsync(parent, { intermediates: true });
  }
  await copyAsync({ from: source, to: destination });
  options.onFile?.();
  return 1;
}

/** Deletes destination entries that no longer exist in the local source tree. */
async function pruneTree(
  source: string,
  destination: string,
  options: { root?: boolean } = {},
): Promise<void> {
  const sourceInfo = await getInfoAsync(source).catch(() => ({ exists: false } as const));
  const destInfo = await getInfoAsync(destination).catch(() => ({ exists: false } as const));
  const destIsDirectory = Boolean((destInfo as { isDirectory?: boolean }).isDirectory);
  const sourceIsDirectory = Boolean((sourceInfo as { isDirectory?: boolean }).isDirectory);
  if (!destInfo.exists || !destIsDirectory) return;
  if (!sourceInfo.exists || !sourceIsDirectory) {
    await deleteAsync(destination, { idempotent: true });
    return;
  }
  const sourceNames = new Set(
    (await listNames(source)).filter((name) => !isIgnoredName(name, options.root === true)),
  );
  for (const name of await listNames(destination)) {
    if (isIgnoredName(name, options.root === true)) continue;
    const destChild = `${trimSlash(destination)}/${name}`;
    const sourceChild = `${trimSlash(source)}/${name}`;
    if (!sourceNames.has(name)) {
      await deleteAsync(destChild, { idempotent: true });
      continue;
    }
    const destChildInfo = await getInfoAsync(destChild).catch(() => ({ exists: false } as const));
    const sourceChildInfo = await getInfoAsync(sourceChild).catch(() => ({ exists: false } as const));
    const destChildIsDirectory = Boolean((destChildInfo as { isDirectory?: boolean }).isDirectory);
    const sourceChildIsDirectory = Boolean((sourceChildInfo as { isDirectory?: boolean }).isDirectory);
    if (destChildIsDirectory && sourceChildIsDirectory) {
      await pruneTree(sourceChild, destChild);
    } else if (destChildIsDirectory !== sourceChildIsDirectory) {
      await deleteAsync(destChild, { idempotent: true });
    }
  }
}

async function countFiles(uri: string): Promise<number> {
  const info = await getInfoAsync(uri).catch(() => ({ exists: false } as const));
  if (!info.exists) return 0;
  if (!info.isDirectory) return 1;
  let count = 0;
  for (const name of await listNames(uri)) {
    if (name === ".DS_Store") continue;
    count += await countFiles(`${trimSlash(uri)}/${name}`);
  }
  return count;
}

function restoreStagingBase(): string {
  return `${appCacheRoot()}/icloud-restore`;
}

function restoreStagingDir(id: string): string {
  return `${restoreStagingBase()}/${id}`;
}

async function pathExists(uri: string): Promise<boolean> {
  const info = await getInfoAsync(uri).catch(() => ({ exists: false } as const));
  return Boolean(info.exists);
}

async function isStagedDownload(id: string): Promise<boolean> {
  return (await pathExists(`${restoreStagingDir(id)}/Documents`))
    && (await pathExists(`${restoreStagingDir(id)}/State`));
}

function newDownloadId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

async function stageCloudSnapshot(
  id: string,
  cloudWorkspace: string,
  cloudState: string,
  onFile?: () => void,
): Promise<{ workspaceFiles: number; stateFiles: number }> {
  const stagingRoot = restoreStagingDir(id);
  await deleteAsync(stagingRoot, { idempotent: true }).catch(() => {});
  await makeDirectoryAsync(`${stagingRoot}/Documents`, { intermediates: true });
  await makeDirectoryAsync(`${stagingRoot}/State`, { intermediates: true });
  try {
    const workspaceFiles = await copyTree(cloudWorkspace, `${stagingRoot}/Documents`, {
      skipExisting: false,
      root: true,
      onFile,
    });
    const stateFiles = await copyTree(cloudState, `${stagingRoot}/State`, {
      skipExisting: false,
      onFile,
    });
    return { workspaceFiles, stateFiles };
  } catch (error) {
    await deleteAsync(stagingRoot, { idempotent: true }).catch(() => {});
    throw error;
  }
}

/** Download records paired with whether their staged snapshot is still present. */
export async function getICloudDownloadRecords(): Promise<ICloudDownloadRecordView[]> {
  const config = await readICloudSyncConfig();
  const records = config.downloads ?? [];
  return Promise.all(
    records.map(async (record) => ({
      ...record,
      staged: await isStagedDownload(record.id),
    })),
  );
}

async function copyLocalWorkspaceToCloud(localRoot: string, cloudRoot: string): Promise<number> {
  const copied = await copyTree(localRoot, cloudRoot, { skipExisting: false, root: true });
  await pruneTree(localRoot, cloudRoot, { root: true });
  return copied;
}

async function copyCloudWorkspaceToLocal(cloudRoot: string, localRoot: string): Promise<number> {
  return copyTree(cloudRoot, localRoot, { skipExisting: false, root: true });
}

const CONFIG_SKIP = new Set(["icloud-sync.json"]);

async function copyConfigToCloud(localConfig: string, cloudConfig: string): Promise<number> {
  let copied = 0;
  await makeDirectoryAsync(cloudConfig, { intermediates: true });
  const names = await listNames(localConfig);
  for (const name of names) {
    if (CONFIG_SKIP.has(name) || name === ".DS_Store") continue;
    copied += await copyTree(`${trimSlash(localConfig)}/${name}`, `${trimSlash(cloudConfig)}/${name}`, {
      skipExisting: false,
    });
  }
  const cloudNames = await listNames(cloudConfig);
  for (const name of cloudNames) {
    if (!names.includes(name) || CONFIG_SKIP.has(name)) {
      await deleteAsync(`${trimSlash(cloudConfig)}/${name}`, { idempotent: true });
    }
  }
  return copied;
}

/** Copies all app state except trash (and the device-local sync config). */
async function copyAppDataToCloud(localData: string, cloudState: string): Promise<number> {
  await makeDirectoryAsync(cloudState, { intermediates: true });
  let copied = 0;
  const names = await listNames(localData);
  for (const name of names) {
    if (name === "trash" || name === ".DS_Store") continue;
    const source = `${trimSlash(localData)}/${name}`;
    if (name === "config") {
      copied += await copyConfigToCloud(source, `${trimSlash(cloudState)}/config`);
      continue;
    }
    const destination = `${trimSlash(cloudState)}/${name}`;
    copied += await copyTree(source, destination, { skipExisting: false });
    await pruneTree(source, destination);
  }
  const cloudNames = await listNames(cloudState);
  for (const name of cloudNames) {
    if (name === "trash" || name === "config") {
      if (name === "trash") await deleteAsync(`${trimSlash(cloudState)}/trash`, { idempotent: true });
      continue;
    }
    if (!names.includes(name)) {
      await deleteAsync(`${trimSlash(cloudState)}/${name}`, { idempotent: true });
    }
  }
  await deleteAsync(`${trimSlash(cloudState)}/config/icloud-sync.json`, { idempotent: true });
  return copied;
}

async function readJson(uri: string): Promise<Record<string, unknown> | null> {
  try {
    const raw = await readAsStringAsync(uri, { encoding: "utf8" });
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

type ConnectionRecord = {
  id?: string;
  password?: string;
  token?: string;
  localSearchApiKey?: string;
  localProviders?: unknown[];
  [key: string]: unknown;
};

function mergeConnections(localList: ConnectionRecord[], cloudList: ConnectionRecord[]): ConnectionRecord[] {
  const cloudById = new Map<string, ConnectionRecord>();
  for (const entry of cloudList) {
    if (typeof entry?.id === "string") cloudById.set(entry.id, entry);
  }
  const seen = new Set<string>();
  const merged: ConnectionRecord[] = [];
  const mergeOne = (local: ConnectionRecord, cloud: ConnectionRecord): ConnectionRecord => {
    const next: ConnectionRecord = { ...local, ...cloud };
    // The snapshot wins for shared fields, but never blank out a secret that
    // exists only on this device.
    for (const field of ["password", "token", "localSearchApiKey"] as const) {
      if (typeof next[field] !== "string" || !next[field]) {
        if (typeof local[field] === "string" && local[field]) next[field] = local[field];
      }
    }
    if (!Array.isArray(next.localProviders) || next.localProviders.length === 0) {
      if (Array.isArray(local.localProviders) && local.localProviders.length > 0) {
        next.localProviders = local.localProviders;
      }
    }
    return next;
  };
  for (const local of localList) {
    if (typeof local?.id !== "string") continue;
    seen.add(local.id);
    const cloud = cloudById.get(local.id);
    merged.push(cloud ? mergeOne(local, cloud) : local);
  }
  for (const cloud of cloudList) {
    if (typeof cloud?.id !== "string" || seen.has(cloud.id)) continue;
    seen.add(cloud.id);
    merged.push(cloud);
  }
  return merged;
}

/** Merges the cloud config snapshot into the live stores without a full file overwrite. */
async function mergeConfigSnapshotIntoStores(configDir: string): Promise<void> {
  const [cloudConnections, cloudPreferences, cloudWorkspaceSettings] = await Promise.all([
    readJson(`${configDir}/connections.json`),
    readJson(`${configDir}/preferences.json`),
    readJson(`${configDir}/workspace-settings.json`),
  ]);

  if (cloudConnections && cloudConnections.state && typeof cloudConnections.state === "object") {
    const cloudStateObj = cloudConnections.state as Record<string, unknown>;
    const { useConnectionStore } = await import("../stores/connection-store");
    const local = useConnectionStore.getState();
    const localList = Array.isArray(local.savedConnections)
      ? (local.savedConnections as unknown as ConnectionRecord[])
      : [];
    const cloudList = Array.isArray(cloudStateObj.savedConnections)
      ? (cloudStateObj.savedConnections as ConnectionRecord[])
      : [];
    const savedConnections = mergeConnections(localList, cloudList) as unknown as typeof local.savedConnections;
    const ids = new Set(savedConnections.map((entry) => entry.id));
    const cloudActive = typeof cloudStateObj.activeConnectionId === "string"
      ? cloudStateObj.activeConnectionId
      : null;
    // A manual download restores the cloud state, so its active connection
    // wins when valid; otherwise fall back to this device's current choice.
    const activeConnectionId = cloudActive && ids.has(cloudActive)
      ? cloudActive
      : local.activeConnectionId && ids.has(local.activeConnectionId)
        ? local.activeConnectionId
        : local.activeConnectionId;
    useConnectionStore.setState({
      savedConnections,
      activeConnectionId,
      ...(typeof cloudStateObj.demoEnabled === "boolean"
        ? { demoEnabled: cloudStateObj.demoEnabled }
        : {}),
      ...(typeof cloudStateObj.lastConnectedOk === "boolean"
        ? { lastConnectedOk: cloudStateObj.lastConnectedOk }
        : {}),
    });
  }

  if (cloudPreferences && cloudPreferences.state && typeof cloudPreferences.state === "object") {
    const { usePreferencesStore } = await import("../stores/preferences-store");
    const allowed = new Set<string>(PERSISTED_PREFERENCE_KEYS);
    const next: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(cloudPreferences.state as Record<string, unknown>)) {
      if (allowed.has(key)) next[key] = value;
    }
    usePreferencesStore.setState(next as unknown as Parameters<typeof usePreferencesStore.setState>[0]);
  }

  if (
    cloudWorkspaceSettings &&
    cloudWorkspaceSettings.state &&
    typeof cloudWorkspaceSettings.state === "object"
  ) {
    const { useWorkspaceStore } = await import("../stores/workspace-store");
    const allowed = new Set<string>(PERSISTED_WORKSPACE_KEYS);
    const next: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(cloudWorkspaceSettings.state as Record<string, unknown>)) {
      if (allowed.has(key)) next[key] = value;
    }
    useWorkspaceStore.setState(next as unknown as Parameters<typeof useWorkspaceStore.setState>[0]);
  }

  const { flushPersistedState } = await import("../stores/persist-storage");
  await flushPersistedState();
}

async function applyStagedSnapshot(
  stagingRoot: string,
  localData: string,
): Promise<{ workspaceFiles: number; stateFiles: number }> {
  const stagedWorkspace = `${stagingRoot}/Documents`;
  const stagedState = `${stagingRoot}/State`;
  const workspaceFiles = await copyTree(stagedWorkspace, deviceWorkspaceRoot(), {
    skipExisting: false,
    root: true,
  });
  let stateFiles = 0;
  const names = await listNames(stagedState);
  for (const name of names) {
    if (name === "trash" || name === "config" || name === ".DS_Store") continue;
    stateFiles += await copyTree(`${trimSlash(stagedState)}/${name}`, `${trimSlash(localData)}/${name}`, {
      skipExisting: false,
    });
  }
  await mergeConfigSnapshotIntoStores(`${trimSlash(stagedState)}/config`);
  return { workspaceFiles, stateFiles };
}

/** Kept for the one-time legacy live-sync migration (no staging needed). */
async function copyCloudStateToLocal(cloudState: string, localData: string): Promise<number> {
  let copied = 0;
  const names = await listNames(cloudState);
  for (const name of names) {
    if (name === "trash" || name === "config" || name === ".DS_Store") continue;
    copied += await copyTree(`${trimSlash(cloudState)}/${name}`, `${trimSlash(localData)}/${name}`, {
      skipExisting: false,
    });
  }
  await mergeConfigSnapshotIntoStores(`${trimSlash(cloudState)}/config`);
  return copied;
}

async function requireAvailableStatus(): Promise<ICloudStatus> {
  const status = await getICloudStatus(true);
  if (!status.available || !status.workspaceUri || !status.stateUri) {
    throw new Error(`iCloud is unavailable (${status.reason ?? "unknown"}).`);
  }
  registerContainer(status);
  return status;
}

export interface ICloudSyncInfo {
  status: ICloudStatus;
  config: ICloudSyncConfig;
}

export async function getICloudSyncInfo(): Promise<ICloudSyncInfo> {
  const [status, config] = await Promise.all([getICloudStatus(true), readICloudSyncConfig()]);
  if (status.available) registerContainer(status);
  return { status, config };
}

export interface ICloudManualSyncResult {
  workspaceFiles: number;
  stateFiles: number;
  completedAt: string;
}

export interface ICloudDownloadProgress {
  phase: "preparing" | "staging" | "applying";
  completed: number;
  total: number;
}

let uploadInFlight: Promise<ICloudManualSyncResult> | null = null;
let downloadInFlight: Promise<ICloudManualSyncResult> | null = null;
let downloadProgressListener: ((progress: ICloudDownloadProgress) => void) | null = null;

/** Replaces the iCloud snapshot with this device's workspace, memory and Local sessions. */
export function syncLocalToICloud(): Promise<ICloudManualSyncResult> {
  if (uploadInFlight) return uploadInFlight;
  uploadInFlight = runSyncLocalToICloud().finally(() => {
    uploadInFlight = null;
  });
  return uploadInFlight;
}

async function runSyncLocalToICloud(): Promise<ICloudManualSyncResult> {
  const status = await requireAvailableStatus();
  const cloudWorkspace = trimSlash(status.workspaceUri!);
  const cloudState = trimSlash(status.stateUri!);
  await makeDirectoryAsync(cloudWorkspace, { intermediates: true });
  await makeDirectoryAsync(cloudState, { intermediates: true });

  const { flushPersistedState } = await import("../stores/persist-storage");
  await flushPersistedState();
  const workspaceFiles = await copyLocalWorkspaceToCloud(deviceWorkspaceRoot(), cloudWorkspace);
  const stateFiles = await copyAppDataToCloud(appDataRoot(), cloudState);
  const completedAt = new Date().toISOString();
  const previous = await readICloudSyncConfig();
  await writeICloudSyncConfig({
    ...previous,
    mode: "manual",
    lastSyncAt: completedAt,
    uploads: appendRecord(previous.uploads, { at: completedAt, workspaceFiles, stateFiles }),
  });
  return { workspaceFiles, stateFiles, completedAt };
}

/**
 * Copies the iCloud snapshot into local storage. Same-path files are replaced
 * by the snapshot; files that exist only locally are kept.
 */
export function downloadFromICloud(
  onProgress?: (progress: ICloudDownloadProgress) => void,
): Promise<ICloudManualSyncResult> {
  if (downloadInFlight) return downloadInFlight;
  downloadProgressListener = onProgress ?? null;
  downloadInFlight = runDownloadFromICloud().finally(() => {
    downloadInFlight = null;
    downloadProgressListener = null;
  });
  return downloadInFlight;
}

async function runDownloadFromICloud(): Promise<ICloudManualSyncResult> {
  const status = await requireAvailableStatus();
  const cloudWorkspace = trimSlash(status.workspaceUri!);
  const cloudState = trimSlash(status.stateUri!);
  const totalKnown = (await countFiles(cloudWorkspace)) + (await countFiles(cloudState));
  const report = (progress: ICloudDownloadProgress) => downloadProgressListener?.(progress);
  report({ phase: "preparing", completed: 0, total: totalKnown });
  let lastNativeReady = 0;
  let lastNativeTotal = totalKnown;
  const unsubscribe = subscribeICloudDownloadProgress(({ ready, total }) => {
    lastNativeReady = ready;
    lastNativeTotal = total > 0 ? total : lastNativeTotal;
    report({ phase: "preparing", completed: ready, total: lastNativeTotal });
  });
  try {
    console.log("[icloud] prepare container download");
    await prepareICloudContainerDownload(60_000);
    console.log("[icloud] container download prepared");
  } finally {
    unsubscribe();
    report({ phase: "preparing", completed: lastNativeReady, total: lastNativeTotal });
  }

  // Download the whole snapshot into a per-record staging area first; local
  // data is only touched after the user applies this record.
  const downloadId = newDownloadId();
  let staged = 0;
  const total = totalKnown;
  const advance = () => {
    staged += 1;
    report({ phase: "staging", completed: staged, total });
  };
  console.log("[icloud] staging workspace and state files");
  const { workspaceFiles, stateFiles } = await stageCloudSnapshot(
    downloadId,
    cloudWorkspace,
    cloudState,
    advance,
  );
  const completedAt = new Date().toISOString();
  const record: ICloudDownloadRecord = {
    id: downloadId,
    at: completedAt,
    workspaceFiles,
    stateFiles,
  };
  const previous = await readICloudSyncConfig();
  const previousDownloads = previous.downloads ?? [];
  const downloads = appendRecord(previousDownloads, record);
  const keptIds = new Set(downloads.map((entry) => entry.id));
  for (const dropped of previousDownloads) {
    if (!keptIds.has(dropped.id)) {
      await deleteAsync(restoreStagingDir(dropped.id), { idempotent: true }).catch(() => {});
    }
  }
  await writeICloudSyncConfig({
    ...previous,
    mode: "manual",
    lastDownloadAt: completedAt,
    downloads,
  });
  console.log("[icloud] download staged", downloadId, workspaceFiles, stateFiles);
  return { workspaceFiles, stateFiles, completedAt };
}

/** Returns the fully downloaded snapshot waiting for an explicit apply. */
export async function getICloudStagedBackup(): Promise<{ id: string; workspaceFiles: number; stateFiles: number; downloadedAt: string } | null> {
  const records = await getICloudDownloadRecords();
  const staged = records.find((record) => record.staged);
  return staged
    ? {
        id: staged.id,
        workspaceFiles: staged.workspaceFiles,
        stateFiles: staged.stateFiles,
        downloadedAt: staged.at,
      }
    : null;
}

/** Applies one downloaded record to this device. */
export async function applyICloudDownload(
  id: string,
): Promise<{ workspaceFiles: number; stateFiles: number; downloadedAt: string; appliedAt: string }> {
  const config = await readICloudSyncConfig();
  const record = (config.downloads ?? []).find((entry) => entry.id === id);
  if (!record) {
    throw new Error("That iCloud download record no longer exists.");
  }
  if (!(await isStagedDownload(id))) {
    // Old history records (or a cache the OS evicted) may have no local staged
    // copy. Refill this record's staging folder from the current iCloud
    // snapshot so Apply stays usable for every record.
    const status = await requireAvailableStatus();
    await prepareICloudContainerDownload(60_000);
    await stageCloudSnapshot(
      id,
      trimSlash(status.workspaceUri!),
      trimSlash(status.stateUri!),
    );
  }
  const { flushPersistedState } = await import("../stores/persist-storage");
  await flushPersistedState();
  const stagingRoot = restoreStagingDir(id);
  const { workspaceFiles, stateFiles } = await applyStagedSnapshot(stagingRoot, appDataRoot());
  const appliedAt = new Date().toISOString();
  const previous = await readICloudSyncConfig();
  const downloads = (previous.downloads ?? []).map((entry) =>
    entry.id === id ? { ...entry, lastAppliedAt: appliedAt } : entry,
  );
  await writeICloudSyncConfig({
    ...previous,
    mode: "manual",
    lastApplyAt: appliedAt,
    downloads,
  });
  console.log("[icloud] staged snapshot applied", id, workspaceFiles, stateFiles);
  return {
    workspaceFiles: workspaceFiles || record.workspaceFiles,
    stateFiles: stateFiles || record.stateFiles,
    downloadedAt: record.at,
    appliedAt,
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
  if (before !== "" && !before.endsWith(":")) return key;
  return `${before}${to}${after}`;
}

/** Rewrites workspace-scoped preferences after the legacy live root returns local. */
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
  await flushPersistedState();
}

/**
 * The app now keeps working in local storage and syncs manually. An install
 * that still has the old live-sync flag gets the iCloud copy merged back first,
 * then its workspace-scoped preferences return to the local root.
 */
async function migrateLegacyLiveSync(status: ICloudStatus): Promise<void> {
  registerContainer(status);
  if (!status.available || !status.workspaceUri || !status.stateUri) return;
  try {
    await copyCloudWorkspaceToLocal(trimSlash(status.workspaceUri), deviceWorkspaceRoot());
    await copyCloudStateToLocal(trimSlash(status.stateUri), appDataRoot());
    const localRoot = deviceWorkspaceRoot();
    const cloudRoot = trimSlash(status.workspaceUri);
    await remapPreferencesForRoot(cloudRoot, localRoot);
    // The previous Swift build returned percent-encoded paths; remap those too.
    const encodedCloudRoot = cloudRoot.replace(/ /g, "%20");
    if (encodedCloudRoot !== cloudRoot) {
      await remapPreferencesForRoot(encodedCloudRoot, localRoot);
    }
    await writeICloudSyncConfig({
      mode: "manual",
      lastDownloadAt: new Date().toISOString(),
      legacyMigratedAt: new Date().toISOString(),
    });
  } catch {
    // Keep the legacy flag so the migration retries on the next launch.
  }
}

/** Resolved before the app mounts. Keeps working data local for manual sync. */
export async function initializeStorageRoots(): Promise<void> {
  setSyncedStorageRoots(null);
  if (Platform.OS === "web") return;
  const config = await readICloudSyncConfig();
  if (config.enabled === true) {
    const status = await getICloudStatus(true);
    await migrateLegacyLiveSync(status);
  }
  await cleanupLegacyStorage().catch(() => {});
}

/** Kept for diagnostics: whether this process registered an iCloud container. */
export function isICloudContainerRegistered(): boolean {
  return registeredContainerUri !== null;
}
