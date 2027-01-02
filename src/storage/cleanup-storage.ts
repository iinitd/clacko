import {
  deleteAsync,
  getInfoAsync,
  readAsStringAsync,
  writeAsStringAsync,
} from "./synced-fs";
import { appDataRoot } from "./app-paths";

/** Keys that are actually part of PreferencesStore's persisted data. */
export const PERSISTED_PREFERENCE_KEYS = [
  "username",
  "firstLaunchAt",
  "language",
  "appearance",
  "readingMode",
  "epubTypography",
  "sidebarTab",
  "globalQuietProcess",
  "sidebarView",
  "sidebarViewChosen",
  "commentPrompt",
  "collapsedWorkspaceSources",
  "activeBackendKey",
  "preferencesByBackend",
  "lastProvider",
  "lastModel",
  "modelReasoning",
  "lastCwd",
  "lastWorkspaceId",
  "lastDocumentByCwd",
  "lastFolioByCwd",
  "scrollByDocument",
  "agentIdByWorkspaceKey",
  "queuedMessagesByAgent",
  "recentWorkspaces",
  "recentSessions",
  "hiddenWorkspaces",
] as const;

/** Keys that are actually part of WorkspaceStore's persisted data. */
export const PERSISTED_WORKSPACE_KEYS = ["workspaces", "bots"] as const;

async function sanitizeEnvelope(
  uri: string,
  allowedKeys: readonly string[],
): Promise<void> {
  const info = await getInfoAsync(uri).catch(() => ({ exists: false } as const));
  if (!info.exists) return;
  try {
    const raw = await readAsStringAsync(uri, { encoding: "utf8" });
    const parsed = JSON.parse(raw) as { state?: Record<string, unknown>; version?: unknown };
    if (!parsed || typeof parsed !== "object" || !parsed.state || typeof parsed.state !== "object") {
      return;
    }
    const allowed = new Set(allowedKeys);
    let changed = false;
    for (const key of Object.keys(parsed.state)) {
      if (!allowed.has(key)) {
        delete parsed.state[key];
        changed = true;
      }
    }
    if (changed) {
      await writeAsStringAsync(uri, JSON.stringify(parsed, null, 2));
    }
  } catch {
    // A damaged or partial file is left for the store's own recovery.
  }
}

/**
 * Removes legacy app data that is no longer read anywhere:
 * - `clacko-core/identities/` (bot identities now live in `.clacko/bots/bots.json`)
 * - `personal/identity.md` (replaced by each bot's SOUL.md)
 * - stale keys left in persisted preferences / workspace settings
 */
export async function cleanupLegacyStorage(): Promise<void> {
  const dataRoot = appDataRoot();
  await deleteAsync(`${dataRoot}/clacko-core/identities`, { idempotent: true }).catch(() => {});
  await deleteAsync(`${dataRoot}/personal/identity.md`, { idempotent: true }).catch(() => {});
  // Obsolete workspace-level leftovers: root MEMORY.md seed, workspace memory
  // files, and old Local workspace records (all Local chats are personal bots).
  await deleteAsync(`${dataRoot}/memory/MEMORY.md`, { idempotent: true }).catch(() => {});
  await deleteAsync(`${dataRoot}/memory/workspaces`, { idempotent: true }).catch(() => {});
  await deleteAsync(`${dataRoot}/clacko-core/workspaces`, { idempotent: true }).catch(() => {});
  await Promise.all([
    sanitizeEnvelope(`${dataRoot}/config/preferences.json`, PERSISTED_PREFERENCE_KEYS),
    sanitizeEnvelope(`${dataRoot}/config/workspace-settings.json`, PERSISTED_WORKSPACE_KEYS),
  ]);
}
