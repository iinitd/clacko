import { requireOptionalNativeModule } from "expo-modules-core";

/**
 * The app's own iCloud Drive container (iCloud.<bundle id>). Keep this
 * module behind the JS storage layer so older native builds without it still
 * run: every entry point degrades to "not available" instead of throwing.
 */
export interface ICloudStatus {
  available: boolean;
  reason?: "notConfigured" | "notSignedIn" | "unavailable" | "nativeModuleMissing";
  containerIdentifier?: string;
  containerPath?: string;
  containerUri?: string;
  /** iCloud container `Documents`, used as the workspace root when sync is on. */
  workspacePath?: string;
  workspaceUri?: string;
  /** iCloud container `State`, holding synced memory and Local sessions. */
  statePath?: string;
  stateUri?: string;
}

export interface ICloudFileInfo {
  exists: boolean;
  isDirectory?: boolean;
  size?: number;
  modificationTime?: number;
}

interface ClackoICloudNativeModule {
  containerIdentifier?: string;
  getStatusAsync(): Promise<ICloudStatus>;
  ensureDownloadedAsync?(relativePath: string, timeoutMs: number): Promise<boolean>;
  downloadAllAsync?(timeoutMs: number): Promise<boolean>;
  addListener?(
    eventName: string,
    listener: (payload: { ready?: number; total?: number }) => void,
  ): { remove(): void };
  getInfoAsync?(uri: string): Promise<ICloudFileInfo>;
  readAsStringAsync?(uri: string, encoding: string): Promise<string>;
  writeAsStringAsync?(uri: string, content: string, encoding: string): Promise<boolean>;
  readDirectoryAsync?(uri: string): Promise<string[]>;
  makeDirectoryAsync?(uri: string, intermediates: boolean): Promise<boolean>;
  deleteAsync?(uri: string, idempotent: boolean): Promise<boolean>;
  moveAsync?(from: string, to: string): Promise<boolean>;
  copyAsync?(from: string, to: string): Promise<boolean>;
}

export interface ICloudFileOps {
  getInfoAsync(uri: string): Promise<ICloudFileInfo>;
  readAsStringAsync(uri: string, encoding: string): Promise<string>;
  writeAsStringAsync(uri: string, content: string, encoding: string): Promise<boolean>;
  readDirectoryAsync(uri: string): Promise<string[]>;
  makeDirectoryAsync(uri: string, intermediates: boolean): Promise<boolean>;
  deleteAsync(uri: string, idempotent: boolean): Promise<boolean>;
  moveAsync(from: string, to: string): Promise<boolean>;
  copyAsync(from: string, to: string): Promise<boolean>;
}

const nativeModule = requireOptionalNativeModule<ClackoICloudNativeModule>("ClackoICloud");

export const canUseClackoICloud = Boolean(nativeModule?.getStatusAsync);

let cachedStatus: Promise<ICloudStatus> | null = null;

/** Resolves the container once and remembers the outcome for the process. */
export function getICloudStatus(refresh = false): Promise<ICloudStatus> {
  if (!nativeModule?.getStatusAsync) {
    return Promise.resolve({ available: false, reason: "nativeModuleMissing" });
  }
  if (!cachedStatus || refresh) {
    cachedStatus = nativeModule.getStatusAsync().catch(
      (): ICloudStatus => ({ available: false, reason: "unavailable" }),
    );
  }
  return cachedStatus;
}

/**
 * Waits for a placeholder file inside the iCloud container to download.
 * Returns false when the file is not downloaded within the timeout or the
 * native module is missing.
 */
export async function ensureICloudFileDownloaded(
  relativePath: string,
  timeoutMs = 30_000,
): Promise<boolean> {
  if (!nativeModule?.ensureDownloadedAsync) return false;
  return nativeModule.ensureDownloadedAsync(relativePath, timeoutMs).catch(() => false);
}

/**
 * File operations for paths inside the app's iCloud container. They use
 * NSFileCoordinator and wait for placeholder downloads, which expo-file-system
 * cannot do for paths outside its own sandboxes.
 */
export function getICloudFileOps(): ICloudFileOps | null {
  const native = nativeModule;
  if (
    !native?.getInfoAsync ||
    !native?.readAsStringAsync ||
    !native?.writeAsStringAsync ||
    !native?.readDirectoryAsync ||
    !native?.makeDirectoryAsync ||
    !native?.deleteAsync ||
    !native?.moveAsync ||
    !native?.copyAsync
  ) {
    return null;
  }
  return {
    getInfoAsync: (uri) => native.getInfoAsync!(uri),
    readAsStringAsync: (uri, encoding) => native.readAsStringAsync!(uri, encoding),
    writeAsStringAsync: (uri, content, encoding) => native.writeAsStringAsync!(uri, content, encoding),
    readDirectoryAsync: (uri) => native.readDirectoryAsync!(uri),
    makeDirectoryAsync: (uri, intermediates) => native.makeDirectoryAsync!(uri, intermediates),
    deleteAsync: (uri, idempotent) => native.deleteAsync!(uri, idempotent),
    moveAsync: (from, to) => native.moveAsync!(from, to),
    copyAsync: (from, to) => native.copyAsync!(from, to),
  };
}

/** Starts downloading the whole container's placeholders and waits up to timeoutMs. */
export async function prepareICloudContainerDownload(timeoutMs = 60_000): Promise<boolean> {
  if (!nativeModule?.downloadAllAsync) return false;
  return nativeModule.downloadAllAsync(timeoutMs).catch(() => false);
}

/** Reports how many container files finished downloading during prepare. */
export function subscribeICloudDownloadProgress(
  listener: (progress: { ready: number; total: number }) => void,
): () => void {
  if (!nativeModule?.addListener) return () => {};
  const subscription = nativeModule.addListener("onDownloadProgress", (payload) => {
    const ready = typeof payload?.ready === "number" ? payload.ready : 0;
    const total = typeof payload?.total === "number" ? payload.total : 0;
    listener({ ready, total });
  });
  return () => subscription.remove();
}
