import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect } from "react";
import { create } from "zustand";
import type { BackendAgentEntry, BackendWorkspaceEntry, WriterBackend } from "../backend";
import {
  useConnectionStore,
  type BackendConnection,
  type ConnectionListStatus,
} from "./connection-store";
import { agentActivityKey, useAgentActivityStore } from "./agent-activity-store";
import { useTokenLedgerStore } from "./token-ledger-store";
import { startVisibilityAwarePoller } from "../utils/visibility-poller";

/** Discovery belongs to its source connection; backend IDs remain unchanged. */
export interface BackendCatalogEntry {
  connectionId: string;
  label: string;
  endpoint: string;
  /** Runtime-only view of the connection, rebuilt on every sync; never cached. */
  connectionStatus: ConnectionListStatus;
  connectionMessage: string | null;
  workspaces: BackendWorkspaceEntry[];
  sessions: BackendAgentEntry[];
  workspacesLoaded: boolean;
  sessionsLoaded: boolean;
  workspacesError: string | null;
  sessionsError: string | null;
}
interface BackendCatalogStore {
  entries: BackendCatalogEntry[];
  loading: boolean;
  refresh: (connectionId?: string, options?: { workspaces?: boolean }) => Promise<void>;
  syncConnections: () => void;
}
const clients = new Map<string, WriterBackend>();
const inFlight = new Map<string, { client: WriterBackend; promise: Promise<void> }>();

// Live agent updates are newer than any catalog snapshot that was already in
// flight. Remember the most recent update per session so a late response cannot
// put back its stale status (e.g. a spinner on a finished session).
let liveUpdateSequence = 0;
const liveSessionUpdates = new Map<string, { sequence: number; agent: BackendAgentEntry["agent"] }>();

function mergeWithLiveUpdates(
  connectionId: string,
  sessions: BackendAgentEntry[],
  sinceSequence: number,
): BackendAgentEntry[] {
  let changed = false;
  const merged = sessions.map((entry) => {
    const live = liveSessionUpdates.get(agentActivityKey(connectionId, entry.agent.id));
    if (!live || live.sequence <= sinceSequence) return entry;
    changed = true;
    return { agent: live.agent };
  });
  return changed ? merged : sessions;
}

// The catalog is the workspace list. Persisting it lets the list render the
// workspaces and sessions from the previous launch while connections are still
// waking up, instead of showing an empty sidebar.
const CACHE_KEY = "clacko-catalog-cache";
let cacheTimer: ReturnType<typeof setTimeout> | null = null;

function cacheableEntries(entries: BackendCatalogEntry[]): BackendCatalogEntry[] {
  return entries.map((entry) => ({
    ...entry,
    // Connection status is runtime-only: a cached copy would describe the last
    // launch, not this one.
    connectionStatus: "offline" as const,
    connectionMessage: null,
    workspacesError: null,
    sessionsError: null,
    workspacesLoaded: true,
    sessionsLoaded: true,
  }));
}

function connectionListStatus(live: BackendConnection | undefined): ConnectionListStatus {
  if (!live) return "offline";
  const state = live.connectionState;
  if (state.status === "connected") return "connected";
  if (state.status === "disposed" || (state.status === "disconnected" && state.reason)) return "error";
  return "connecting";
}

function connectionListMessage(live: BackendConnection | undefined): string | null {
  return live?.connectionState.status === "disconnected"
    ? live.connectionState.reason ?? null
    : null;
}

async function saveCatalogCache(): Promise<void> {
  try {
    await AsyncStorage.setItem(CACHE_KEY, JSON.stringify({
      entries: cacheableEntries(useBackendCatalogStore.getState().entries),
    }));
  } catch {
    // The cache is an optimization; a failed write must not affect the app.
  }
}

function scheduleCatalogCacheSave(): void {
  if (cacheTimer) clearTimeout(cacheTimer);
  cacheTimer = setTimeout(() => {
    cacheTimer = null;
    void saveCatalogCache();
  }, 800);
}

/** Flush the workspace cache, e.g. when the app goes to the background. */
export async function flushCatalogCache(): Promise<void> {
  if (cacheTimer) {
    clearTimeout(cacheTimer);
    cacheTimer = null;
  }
  await saveCatalogCache();
}

/** Whether two catalog session lists carry the same row data. */
function sameSessions(previous: BackendAgentEntry[], next: BackendAgentEntry[]): boolean {
  if (previous.length !== next.length) return false;
  for (let index = 0; index < previous.length; index += 1) {
    const a = previous[index]!.agent;
    const b = next[index]!.agent;
    if (
      a.id !== b.id ||
      a.updatedAt !== b.updatedAt ||
      a.status !== b.status ||
      a.title !== b.title ||
      a.cwd !== b.cwd ||
      a.archivedAt !== b.archivedAt
    ) return false;
  }
  return true;
}

function isValidCachedEntry(value: unknown): value is BackendCatalogEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<BackendCatalogEntry>;
  return typeof entry.connectionId === "string" &&
    Array.isArray(entry.workspaces) &&
    Array.isArray(entry.sessions);
}

/**
 * Feed session usage into the local ledger. Catalog fetches all pages, so this
 * sees each session's newest cumulative totals; the ledger keeps the maximum and
 * survives the session leaving the catalog through archive or deletion.
 */
function observeSessionUsage(connectionId: string, sessions: BackendAgentEntry[]): void {
  if (sessions.length === 0) return;
  const ledger = useTokenLedgerStore.getState().observeSession;
  for (const { agent } of sessions) {
    ledger(connectionId, agent.id, agent.usage);
  }
}

function observeSessionUsageForCache(entries: BackendCatalogEntry[]): void {
  for (const entry of entries) observeSessionUsage(entry.connectionId, entry.sessions);
}

async function loadCatalogCache(): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as { entries?: unknown };
    if (!Array.isArray(parsed.entries)) return;
    const cached = parsed.entries
      .filter(isValidCachedEntry)
      .map((entry) => ({
        ...entry,
        connectionStatus: "offline" as const,
        connectionMessage: null,
        workspacesError: null,
        sessionsError: null,
        workspacesLoaded: true,
        sessionsLoaded: true,
      }));
    if (cached.length === 0) return;
    observeSessionUsageForCache(cached);
    useBackendCatalogStore.setState((state) => ({
      entries: mergeCachedEntries(state.entries, cached),
    }));
  } catch {
    // A corrupt cache falls back to an empty list and a fresh fetch.
  }
}

function mergeCachedEntries(
  current: BackendCatalogEntry[],
  cached: BackendCatalogEntry[],
): BackendCatalogEntry[] {
  const byId = new Map(cached.map((entry) => [entry.connectionId, entry]));
  const merged = current.map((entry) => {
    const previous = byId.get(entry.connectionId);
    byId.delete(entry.connectionId);
    if (!previous) return entry;
    // Keep data that is already loaded. Empty startup rows are filled from the
    // cache so workspaces are visible before the first refresh returns.
    if (entry.workspaces.length > 0 || entry.sessions.length > 0) return entry;
    return {
      ...previous,
      label: entry.label || previous.label,
      endpoint: entry.endpoint || previous.endpoint,
      connectionStatus: entry.connectionStatus,
      connectionMessage: entry.connectionMessage,
      workspacesError: null,
      sessionsError: null,
    };
  });
  for (const leftover of byId.values()) merged.push(leftover);
  return merged;
}

function emptyEntry(
  connection: BackendConnection,
  status: ConnectionListStatus,
  message: string | null,
): BackendCatalogEntry {
  return { connectionId: connection.id, label: connection.label,
    endpoint: connection.mode === "relay" ? "Relay" : connection.endpoint,
    connectionStatus: status,
    connectionMessage: message,
    workspaces: [], sessions: [], workspacesLoaded: false, sessionsLoaded: false,
    workspacesError: null, sessionsError: null };
}
function message(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}
export function catalogItemKey(connectionId: string, itemId: string): string {
  return JSON.stringify([connectionId, itemId]);
}

export const useBackendCatalogStore = create<BackendCatalogStore>()((set, get) => ({
  entries: [], loading: false,
  syncConnections: () => {
    const connections = useConnectionStore.getState().connections;
    const connectingIds = new Set(useConnectionStore.getState().connectingConnectionIds);
    const oldEntries = get().entries;
    const ids = new Set(connections.map((connection) => connection.id));
    for (const id of clients.keys()) if (!ids.has(id)) clients.delete(id);
    const entries = connections.map((connection) => {
      // Keep the previous catalog row across reconnects. The cached/fresh
      // workspaces stay visible while this client is still connecting.
      const entry = oldEntries.find((row) => row.connectionId === connection.id);
      clients.set(connection.id, connection.client);
      const status: ConnectionListStatus = connectingIds.has(connection.id)
        ? "connecting"
        : connectionListStatus(connection);
      const message = connectionListMessage(connection);
      if (!entry) return emptyEntry(connection, status, message);
      if (entry.label === connection.label &&
          entry.connectionStatus === status &&
          entry.connectionMessage === message) return entry;
      return { ...entry, label: connection.label, connectionStatus: status, connectionMessage: message };
    });
    // Saved servers that are not live right now (disconnected, or still waking
    // up) keep a row too. The workspace list is where a server is opened, so it
    // must not hide the ones that are currently offline — otherwise the only way
    // back to them is retyping the URL in Add connection.
    const savedConnections = useConnectionStore.getState().savedConnections;
    for (const saved of savedConnections) {
      if (ids.has(saved.id)) continue;
      const previous = oldEntries.find((row) => row.connectionId === saved.id);
      const status: ConnectionListStatus = connectingIds.has(saved.id) ? "connecting" : "offline";
      if (previous) {
        entries.push(
          previous.label === saved.label &&
          previous.connectionStatus === status &&
          previous.connectionMessage === null
            ? previous
            : { ...previous, label: saved.label, connectionStatus: status, connectionMessage: null },
        );
      } else {
        entries.push({
          connectionId: saved.id,
          label: saved.label,
          endpoint: saved.mode === "relay" ? "Relay" : saved.endpoint,
          connectionStatus: status,
          connectionMessage: null,
          workspaces: [],
          sessions: [],
          workspacesLoaded: true,
          sessionsLoaded: true,
          workspacesError: null,
          sessionsError: null,
        });
      }
    }
    // Groups follow the saved-connection order, not whichever client finished
    // connecting first. The live array can complete in any order at launch.
    const savedOrder = new Map(savedConnections.map((entry, index) => [entry.id, index]));
    entries.sort((a, b) =>
      (savedOrder.get(a.connectionId) ?? Number.MAX_SAFE_INTEGER) -
      (savedOrder.get(b.connectionId) ?? Number.MAX_SAFE_INTEGER));
    if (entries.length !== oldEntries.length || entries.some((entry, index) => entry !== oldEntries[index])) {
      set({ entries });
      scheduleCatalogCacheSave();
    }
  },
  refresh: async (connectionId, options) => {
    get().syncConnections();
    const connections = useConnectionStore.getState().connections.filter((connection) =>
      (!connectionId || connection.id === connectionId) && connection.connectionState.status === "connected");
    await Promise.all(connections.map(async (connection) => {
      const currentRequest = inFlight.get(connection.id);
      if (currentRequest?.client === connection.client) return currentRequest.promise;
      const currentEntry = get().entries.find((row) => row.connectionId === connection.id);
      const loadWorkspaces = options?.workspaces ?? !currentEntry?.workspacesLoaded;
      const isCurrent = () => useConnectionStore.getState().connections.some((item) =>
        item.id === connection.id && item.client === connection.client);
      const update = (patch: Partial<BackendCatalogEntry>) => {
        if (!isCurrent()) return;
        set((state) => ({ entries: state.entries.map((entry) =>
          entry.connectionId === connection.id ? { ...entry, ...patch } : entry) }));
      };
      const liveSequenceAtStart = liveUpdateSequence;
      const request = (async () => {
        const tasks: Promise<void>[] = [];
        if (loadWorkspaces) tasks.push((async () => {
          try {
            const result = await connection.client.fetchWorkspaces();
            update({ workspaces: result.entries, workspacesLoaded: true, workspacesError: null });
          } catch (error) { update({ workspacesLoaded: true, workspacesError: message(error, "Could not load workspaces") }); }
        })());
        tasks.push((async () => {
          try {
            const sessions: BackendAgentEntry[] = [];
            const seenCursors = new Set<string>();
            let cursor: string | undefined;
            do {
              const result = await connection.client.fetchAgents({ scope: "active", filter: { includeArchived: false },
                sort: [{ key: "updated_at", direction: "desc" }], page: { limit: 100, cursor } });
              if (!isCurrent()) return;
              sessions.push(...result.entries.filter((entry) => !entry.agent.archivedAt));
              cursor = result.pageInfo.hasMore ? result.pageInfo.nextCursor ?? undefined : undefined;
              if (result.pageInfo.hasMore && !cursor) throw new Error("Session pagination did not provide its next cursor");
              if (cursor && seenCursors.has(cursor)) throw new Error("Session pagination did not advance");
              if (cursor) seenCursors.add(cursor);
            } while (cursor);
            observeSessionUsage(connection.id, sessions);
            // Keep changes that arrived live while this snapshot was in flight.
            const latest = mergeWithLiveUpdates(connection.id, sessions, liveSequenceAtStart);
            // The poll usually re-reads an unchanged list. Replacing the array
            // would re-render every session list for nothing, so compare first.
            const unchanged = Boolean(currentEntry?.sessionsLoaded) &&
              sameSessions(currentEntry?.sessions ?? [], latest);
            if (!unchanged) {
              useAgentActivityStore.getState().noteSessions(connection.id, latest, true);
              update({ sessions: latest, sessionsLoaded: true, sessionsError: null });
            } else if (currentEntry?.sessionsError) {
              update({ sessionsError: null });
            }
          } catch (error) { update({ sessionsLoaded: true, sessionsError: message(error, "Could not load sessions") }); }
        })());
        await Promise.all(tasks);
      })();
      inFlight.set(connection.id, { client: connection.client, promise: request });
      set({ loading: true });
      try { await request; }
      finally {
        if (inFlight.get(connection.id)?.promise === request) inFlight.delete(connection.id);
        set({ loading: inFlight.size > 0 });
      }
    }));
  },
}));

// Start reading the cache immediately so a sheet opened during startup already
// has workspaces to show.
void loadCatalogCache();

/** Keep the visible catalog current across all online backends. */
export function useBackendCatalog({ enabled = true }: { enabled?: boolean } = {}): { entries: BackendCatalogEntry[]; loading: boolean } {
  const entries = useBackendCatalogStore((state) => state.entries);
  const loading = useBackendCatalogStore((state) => state.loading);
  useEffect(() => {
    useBackendCatalogStore.getState().syncConnections();
    let stopped = false;
    let currentConnections = useConnectionStore.getState().connections;
    let currentConnectingIds = useConnectionStore.getState().connectingConnectionIds;
    let stopUpdates: Array<() => void> = [];
    const bindUpdates = () => {
      stopUpdates.forEach((stop) => stop());
      stopUpdates = currentConnections.map((connection) => connection.client.onAgentUpdate((message) => {
        if (stopped || !useConnectionStore.getState().connections.some((item) => item.client === connection.client)) return;
        useTokenLedgerStore.getState().observeSession(connection.id, message.agentId, message.agent.usage);
        liveUpdateSequence += 1;
        liveSessionUpdates.set(agentActivityKey(connection.id, message.agentId), {
          sequence: liveUpdateSequence,
          agent: message.agent,
        });
        useAgentActivityStore.getState().noteSessions(connection.id, [{ agent: message.agent }]);
        useBackendCatalogStore.setState((state) => ({ entries: state.entries.map((entry) => {
          if (entry.connectionId !== connection.id) return entry;
          const exists = entry.sessions.some((row) => row.agent.id === message.agentId);
          if (!exists) return entry;
          return { ...entry, sessions: entry.sessions.map((row) => row.agent.id === message.agentId ? { agent: message.agent } : row) };
        }) }));
      }));
    };
    if (enabled) bindUpdates();
    const stopConnection = useConnectionStore.subscribe((state) => {
      const connectionsChanged = state.connections !== currentConnections;
      const connectingChanged = state.connectingConnectionIds !== currentConnectingIds;
      if (!connectionsChanged && !connectingChanged) return;
      const next = state.connections;
      const changed = connectionsChanged && (next.length !== currentConnections.length || next.some((connection, index) => {
        const previous = currentConnections[index];
        return previous?.client !== connection.client || previous.connectionState.status !== connection.connectionState.status;
      }));
      currentConnections = next;
      currentConnectingIds = state.connectingConnectionIds;
      // Status belongs to every screen that lists connections, even before a
      // session is open. Only the data refresh waits for `enabled`.
      useBackendCatalogStore.getState().syncConnections();
      if (enabled && changed) {
        bindUpdates();
        void useBackendCatalogStore.getState().refresh(undefined, { workspaces: true });
      }
    });
    // A safety net for sessions created by other clients: live updates handle
    // this connection's own changes, so a slower poll is enough and keeps the
    // foreground free of three-second list re-renders.
    const stopPolling = enabled
      ? startVisibilityAwarePoller(() => useBackendCatalogStore.getState().refresh(), 60_000, { runImmediately: true })
      : () => {};
    return () => { stopped = true; stopConnection(); stopPolling(); stopUpdates.forEach((stop) => stop()); };
  }, [enabled]);
  return { entries, loading };
}
