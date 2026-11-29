import { Platform } from "react-native";
import { cacheDirectory, documentDirectory } from "expo-file-system/legacy";

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

/** The local workspace root: the app's Documents directory (shown as Home). */
export function appWorkspaceRoot(): string {
  const base = documentDirectory;
  if (!base) throw new Error("The local workspace is unavailable on this platform.");
  return trimTrailingSlash(base);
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

/** Regenerable data: ebook extraction, search indexes, temp files. */
export function appCacheRoot(): string {
  const container = appContainerRoot();
  if (Platform.OS === "ios") return `${container}/Library/Caches/Clacko`;
  const cache = cacheDirectory ?? `${container}/cache`;
  return `${trimTrailingSlash(cache)}/Clacko`;
}
