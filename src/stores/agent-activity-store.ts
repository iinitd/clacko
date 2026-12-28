import { create } from "zustand";
import type { BackendAgentEntry } from "../backend";

// Cross-session activity bookkeeping for the workspace lists. The catalog
// already carries each agent's current status; this store adds the one thing a
// snapshot cannot: whether a session *just* finished while the reader was
// looking somewhere else. That transient is what turns into the "Done" mark,
// and it is cleared when the session is opened.

export function agentActivityKey(connectionId: string, agentId: string): string {
  return `${connectionId}\u0000${agentId}`;
}

interface AgentActivityStore {
  running: Record<string, true>;
  completedAt: Record<string, number>;
  lastStatus: Record<string, string>;
  // The session currently on screen. A turn that ends there is already seen,
  // so it must not produce an unread dot anywhere in the app.
  viewedKey: string | null;
  noteSessions: (
    connectionId: string,
    sessions: BackendAgentEntry[],
    // A full catalog page can also prune sessions that disappeared (archived
    // or deleted), so a stale spinner never outlives the session itself.
    fullSnapshot?: boolean,
  ) => void;
  markSeen: (connectionId: string, agentIds: string[]) => void;
  setViewedSession: (connectionId: string | null, agentId: string | null) => void;
}

export const useAgentActivityStore = create<AgentActivityStore>()((set) => ({
  running: {},
  completedAt: {},
  lastStatus: {},
  viewedKey: null,

  noteSessions: (connectionId, sessions, fullSnapshot = false) =>
    set((state) => {
      let running = state.running;
      let completedAt = state.completedAt;
      let lastStatus = state.lastStatus;
      let changed = false;

      // Copy lazily: the catalog poll usually reports the same statuses, and
      // those ticks should not allocate or wake any list subscriber.
      const editable = () => {
        if (!changed) {
          running = { ...running };
          completedAt = { ...completedAt };
          lastStatus = { ...lastStatus };
          changed = true;
        }
      };

      const prefix = `${connectionId}\u0000`;
      const present = fullSnapshot ? new Set<string>() : null;

      for (const { agent } of sessions) {
        const key = agentActivityKey(connectionId, agent.id);
        present?.add(key);
        const previous = lastStatus[key];
        const wasRunning = previous === "running" || Boolean(running[key]);
        if (previous !== agent.status) {
          editable();
          lastStatus[key] = agent.status;
        }

        if (agent.status === "running") {
          // Keep an earlier completedAt: while a new turn runs the row shows
          // "Working…" anyway, and if this turn's idle snapshot is missed the
          // previous "Done" still survives instead of disappearing forever.
          if (!running[key]) {
            editable();
            running[key] = true;
          }
        } else {
          if (running[key]) {
            editable();
            delete running[key];
          }
          // Only a running -> not-running transition counts as finished.
          // Sessions that were already idle when first discovered must not
          // light up as "Done" just because the app started.
          if (wasRunning) {
            editable();
            if (key === state.viewedKey) {
              // The turn finished while the reader had this session open.
              delete completedAt[key];
            } else {
              completedAt[key] = Date.now();
            }
          }
        }
      }

      if (present) {
        for (const key of Object.keys(lastStatus)) {
          if (!key.startsWith(prefix) || present.has(key)) continue;
          editable();
          delete lastStatus[key];
          delete running[key];
          delete completedAt[key];
        }
      }

      return changed ? { running, completedAt, lastStatus } : {};
    }),

  markSeen: (connectionId, agentIds) =>
    set((state) => {
      let completedAt: Record<string, number> | null = null;
      for (const agentId of agentIds) {
        const key = agentActivityKey(connectionId, agentId);
        if (!(key in state.completedAt)) continue;
        completedAt ??= { ...state.completedAt };
        delete completedAt[key];
      }
      return completedAt ? { completedAt } : {};
    }),

  setViewedSession: (connectionId, agentId) =>
    set((state) => {
      const viewedKey =
        connectionId && agentId ? agentActivityKey(connectionId, agentId) : null;
      let completedAt = state.completedAt;
      if (viewedKey && viewedKey in completedAt) {
        completedAt = { ...completedAt };
        delete completedAt[viewedKey];
      }
      if (viewedKey === state.viewedKey && completedAt === state.completedAt) return {};
      return { viewedKey, ...(completedAt !== state.completedAt ? { completedAt } : {}) };
    }),
}));
