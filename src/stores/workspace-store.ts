import { create } from "zustand";
import { persist } from "zustand/middleware";
import { persistStorage } from "./persist-storage";
import { normalizeWorkspaceCwd } from "./workspace-session-key";
import { APP_DATA_SCHEMA_VERSION } from "../storage/schema";
import { PERSISTED_WORKSPACE_KEYS } from "../storage/cleanup-storage";
import { usePreferencesStore } from "./preferences-store";

/** Per-workspace settings live here, keyed by connection and normalized cwd. */
export function workspaceSettingsKey(connectionId: string, cwd: string): string {
  return `${connectionId}:${normalizeWorkspaceCwd(cwd)}`;
}

/** Per-bot chat settings, keyed by connection and bot identity. */
export function botSettingsKey(connectionId: string, botId: string): string {
  return `${connectionId}:${botId}`;
}

export interface WorkspaceSettings {
  /** Hide thinking and tool rows in this workspace; only "typing" shows. */
  quietProcess?: boolean;
}

interface WorkspaceStore {
  workspaces: Record<string, WorkspaceSettings>;
  /** Bot chats default to hiding process; this stores explicit per-bot overrides. */
  bots: Record<string, WorkspaceSettings>;
  setQuietProcess: (connectionId: string, cwd: string, quiet: boolean) => void;
  setBotQuietProcess: (connectionId: string, botId: string, quiet: boolean) => void;
}

export const useWorkspaceStore = create<WorkspaceStore>()(
  persist(
    (set) => ({
      workspaces: {},
      bots: {},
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
      setBotQuietProcess: (connectionId, botId, quiet) =>
        set((state) => {
          const key = botSettingsKey(connectionId, botId);
          const current = state.bots[key] ?? {};
          return {
            bots: {
              ...state.bots,
              [key]: { ...current, quietProcess: quiet },
            },
          };
        }),
    }),
    {
      name: "clacko-workspace-settings",
      storage: persistStorage,
      version: APP_DATA_SCHEMA_VERSION,
      partialize: (state) => {
        const persisted: Record<string, unknown> = {};
        for (const key of PERSISTED_WORKSPACE_KEYS) {
          persisted[key] = state[key as keyof WorkspaceStore];
        }
        return persisted as unknown as WorkspaceStore;
      },
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<WorkspaceStore>;
        return {
          ...current,
          workspaces: saved.workspaces ?? {},
          bots: saved.bots ?? {},
        };
      },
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
  options?: { kind?: "personal" | "workspace" | null; botId?: string | null },
): boolean {
  const globalQuiet = usePreferencesStore((state) => state.globalQuietProcess);
  const override = useWorkspaceStore((state) =>
    connectionId && cwd
      ? state.workspaces[workspaceSettingsKey(connectionId, cwd)]?.quietProcess
      : undefined,
  );
  const botOverride = useWorkspaceStore((state) =>
    connectionId && options?.botId
      ? state.bots[botSettingsKey(connectionId, options.botId)]?.quietProcess
      : undefined,
  );
  if (options?.kind === "personal") return botOverride ?? true;
  return override ?? globalQuiet;
}
