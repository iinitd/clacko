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

interface ClackoICloudNativeModule {
  containerIdentifier?: string;
  getStatusAsync(): Promise<ICloudStatus>;
  ensureDownloadedAsync?(relativePath: string, timeoutMs: number): Promise<boolean>;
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
