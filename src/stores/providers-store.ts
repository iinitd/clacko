import { create } from "zustand";
import type {
  AgentModelDefinition,
  ProviderStatus,
  WriterBackend,
} from "../backend";
import { useConnectionStore } from "./connection-store";
import { normalizeWorkspaceCwd } from "./workspace-session-key";
import { useSessionStore } from "./session-store";

// A single cached view of every provider the daemon knows about, together with
// each provider's models. Workspace opening and the in-session switcher share it.
//
// We use `getProvidersSnapshot`, which returns ALL providers (not just the
// currently-usable one) along with their models in a single round trip. Each
// entry carries a `status`/`enabled` flag so the UI can indicate which
// providers are actually ready.
export interface ProviderEntry {
  provider: string;
  label: string;
  status: ProviderStatus;
  enabled: boolean;
  available: boolean;
  error?: string;
  models: AgentModelDefinition[];
  defaultModeId?: string | null;
}

interface ProvidersStore {
  entries: ProviderEntry[];
  loading: boolean;
  loadedAt: number | null;
  loadedCwd: string | null;
  loadedProvider: string | null;
  /** Connection the cached entries came from; a switch must never reuse them. */
  loadedConnectionId: string | null;
  error: string | null;

  loadProviders: (options?: { cwd?: string; force?: boolean }) => Promise<void>;
  getModels: (provider: string) => AgentModelDefinition[];
  reset: () => void;
}

const STALE_MS = 60_000;
let providersGeneration = 0;
let loadSequence = 0;
// The request that currently owns the loading flag. A stale request from a
// previous client/connection must never keep a newer connection waiting or
// leave its spinner stuck.
let activeLoad: { token: number; client: WriterBackend; connectionId: string | null } | null = null;

export const useProvidersStore = create<ProvidersStore>()((set, get) => ({
  entries: [],
  loading: false,
  loadedAt: null,
  loadedCwd: null,
  loadedProvider: null,
  loadedConnectionId: null,
  error: null,

  loadProviders: async (options) => {
    const client = useConnectionStore.getState().client;
    const connectionId = useConnectionStore.getState().activeConnectionId;
    if (!client) {
      set({ error: "Not connected to backend" });
      return;
    }

    const requestedCwd = options?.cwd ? normalizeWorkspaceCwd(options.cwd) : null;
    const requestedProvider = client.kind === "openclaw" || client.kind === "opencode" || client.kind === "clacko"
      ? useSessionStore.getState().provider
      : null;
    const { loadedAt, loadedCwd, loadedProvider, loadedConnectionId, loading } = get();
    const ownerIsHere =
      activeLoad !== null &&
      activeLoad.token === loadSequence &&
      activeLoad.client === client &&
      activeLoad.connectionId === connectionId;
    if (loading && ownerIsHere) {
      const generation = providersGeneration;
      const waitingToken = activeLoad!.token;
      await new Promise<void>((resolve) => {
        const unsubscribe = useProvidersStore.subscribe((state) => {
          if (state.loading && activeLoad?.token === waitingToken) return;
          unsubscribe();
          resolve();
        });
        if (!(get().loading && activeLoad?.token === waitingToken)) {
          unsubscribe();
          resolve();
        }
      });
      if (
        generation !== providersGeneration ||
        useConnectionStore.getState().client !== client ||
        useConnectionStore.getState().activeConnectionId !== connectionId
      ) return;
      // An in-flight snapshot may have been requested for another directory.
      // Scoped opening must await its own snapshot before choosing defaults;
      // a matching in-flight load already satisfies a forced refresh, so do
      // not start a redundant second request and spinner cycle.
      return get().loadProviders({ ...options, force: false });
    }
    const connectionChanged = loadedConnectionId !== connectionId;
    if (
      !options?.force &&
      !connectionChanged &&
      loadedCwd === requestedCwd &&
      loadedProvider === requestedProvider &&
      loadedAt !== null &&
      Date.now() - loadedAt < STALE_MS &&
      get().entries.length > 0
    ) {
      return;
    }

    const generation = providersGeneration;
    const token = ++loadSequence;
    activeLoad = { token, client, connectionId };
    const isCurrent = () =>
      token === loadSequence &&
      activeLoad?.token === token &&
      generation === providersGeneration &&
      useConnectionStore.getState().client === client &&
      useConnectionStore.getState().activeConnectionId === connectionId;
    set({ loading: true, error: null,
      ...(connectionChanged || loadedCwd !== requestedCwd || loadedProvider !== requestedProvider
        ? { entries: [], loadedAt: null }
        : {}) });
    try {
      const snapshot = await client.getProvidersSnapshot(
        options?.cwd ? { cwd: options.cwd } : undefined,
      );
      if (!isCurrent()) return;
      console.log("[models] providers loaded", {
        kind: client.kind,
        entries: snapshot.entries.map((entry) => ({
          provider: entry.provider,
          status: entry.status,
          models: entry.models.length,
        })),
      });
      const entries: ProviderEntry[] = snapshot.entries.map((e) => ({
        provider: e.provider,
        label: e.label ?? e.provider,
        status: e.status,
        enabled: e.enabled,
        available: e.status === "ready",
        error: e.error,
        models: e.models ?? [],
        defaultModeId: e.defaultModeId,
      }));
      activeLoad = null;
      set({
        entries,
        loading: false,
        loadedAt: Date.now(),
        loadedCwd: requestedCwd,
        loadedProvider: requestedProvider,
        loadedConnectionId: connectionId,
      });
    } catch (err) {
      if (!isCurrent()) return;
      console.log("[models] providers failed", {
        kind: client.kind,
        message: err instanceof Error ? err.message : String(err),
      });
      activeLoad = null;
      set({
        loading: false,
        error: err instanceof Error ? err.message : "Failed to load providers",
      });
    }
  },

  getModels: (provider) => {
    return get().entries.find((e) => e.provider === provider)?.models ?? [];
  },

  reset: () => {
    providersGeneration++;
    loadSequence++;
    activeLoad = null;
    set({
      entries: [],
      loading: false,
      loadedAt: null,
      loadedCwd: null,
      loadedProvider: null,
      loadedConnectionId: null,
      error: null,
    });
  },
}));
