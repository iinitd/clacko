import { create } from "zustand";
import { persist } from "zustand/middleware";
import { persistStorage } from "./persist-storage";
import { normalizeWorkspaceCwd } from "./workspace-session-key";
import { APP_DATA_SCHEMA_VERSION } from "../storage/schema";
import { usePreferencesStore } from "./preferences-store";

/** Per-workspace settings live here, keyed by connection and normalized cwd. */
export function workspaceSettingsKey(connectionId: string, cwd: string): string {
  return `${connectionId}:${normalizeWorkspaceCwd(cwd)}`;
}

export interface WorkspaceSettings {
  /** Hide thinking and tool rows in this workspace; only "typing" shows. */
  quietProcess?: boolean;
}

interface WorkspaceStore {
  workspaces: Record<string, WorkspaceSettings>;
  setQuietProcess: (connectionId: string, cwd: string, quiet: boolean) => void;
}

export const useWorkspaceStore = create<WorkspaceStore>()(
  persist(
    (set) => ({
      workspaces: {},
      setQuietProcess: (connectionId, cwd, quiet) =>
        set((state) => {
          const key = workspaceSettingsKey(connectionId, cwd);
          const current = state.workspaces[key] ?? {};
          return {
            workspaces: {
              ...state.workspaces,
              [key]: { ...current, quietProcess: quiet },
            },
          };
        }),
    }),
    {
      name: "clacko-workspace-settings",
      storage: persistStorage,
      version: APP_DATA_SCHEMA_VERSION,
    },
  ),
);

/**
 * True when thinking and tool rows are hidden. A workspace's own setting wins
 * over the global one; without either it stays off.
 */
export function useQuietProcess(
  connectionId: string | null | undefined,
  cwd: string | null | undefined,
): boolean {
  const globalQuiet = usePreferencesStore((state) => state.globalQuietProcess);
  const override = useWorkspaceStore((state) =>
    connectionId && cwd
      ? state.workspaces[workspaceSettingsKey(connectionId, cwd)]?.quietProcess
      : undefined,
  );
  return override ?? globalQuiet;
}
