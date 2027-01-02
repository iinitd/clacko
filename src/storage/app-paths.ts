import { Platform } from "react-native";
import { cacheDirectory, documentDirectory } from "expo-file-system/legacy";

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

/**
 * Synced roots resolved at startup when iCloud sync is on. Module state is
 * enough because every helper is called from functions, never captured at
 * import time; a toggle takes effect on the next app launch.
 */
let syncedRoots: { workspaceRoot: string; stateRoot: string } | null = null;

export function setSyncedStorageRoots(
  roots: { workspaceRoot: string; stateRoot: string } | null,
): void {
  syncedRoots = roots
    ? {
        workspaceRoot: trimTrailingSlash(roots.workspaceRoot),
        stateRoot: trimTrailingSlash(roots.stateRoot),
      }
    : null;
}

export function hasSyncedStorageRoots(): boolean {
  return syncedRoots !== null;
}

/** The device's own Documents directory, which stays a local backup while synced. */
export function deviceWorkspaceRoot(): string {
  const base = documentDirectory;
  if (!base) throw new Error("The local workspace is unavailable on this platform.");
  return trimTrailingSlash(base);
}

/** The local workspace root: the app's Documents directory (shown as Home). */
export function appWorkspaceRoot(): string {
  if (syncedRoots) return syncedRoots.workspaceRoot;
  return deviceWorkspaceRoot();
}

function appContainerRoot(): string {
  const candidates = [cacheDirectory, documentDirectory];
  for (const value of candidates) {
    if (!value) continue;
    const trimmed = trimTrailingSlash(value);
    // iOS: .../Library/Caches or .../Documents; Android: .../cache or .../files.
    const stripped = trimmed.replace(/\/(?:Documents|Library\/Caches|files|cache)$/, "");
    if (stripped !== trimmed) return stripped;
  }
  throw new Error("The app container is unavailable on this platform.");
}

/**
 * App state: config, sessions and memory. It never lives inside the local
 * workspace, so agent file tools cannot reach it.
 */
export function appDataRoot(): string {
  const container = appContainerRoot();
  // Expo's native file APIs only permit writes inside documentDirectory,
  // cacheDirectory and Application Support. On iOS, a bare Library/Clacko
  // folder is rejected with FileNotWritableException.
  return Platform.OS === "ios"
    ? `${container}/Library/Application Support/Clacko`
    : `${container}/app_Clacko`;
}

/**
 * Synced app state (memory, Local sessions, orchestrator records) lives in the
 * iCloud container's State folder when sync is on, and next to local config otherwise.
 */
export function appStateRoot(): string {
  if (syncedRoots) return syncedRoots.stateRoot;
  return appDataRoot();
}

export function appMemoryRoot(): string {
  return `${appStateRoot()}/memory`;
}

export function appSessionsRoot(): string {
  return `${appStateRoot()}/sessions`;
}

export function appCoreRoot(): string {
  return `${appStateRoot()}/clacko-core`;
}

/** Regenerable data: ebook extraction, search indexes, temp files. */
export function appCacheRoot(): string {
  const container = appContainerRoot();
  if (Platform.OS === "ios") return `${container}/Library/Caches/Clacko`;
  const cache = cacheDirectory ?? `${container}/cache`;
  return `${trimTrailingSlash(cache)}/Clacko`;
}
