import { Platform } from "react-native";
import { APP_DATA_SCHEMA_VERSION } from "../storage/schema";
import { create } from "zustand";
import { persist, subscribeWithSelector } from "zustand/middleware";
import type { WriterBackend, ConnectionState, BackendPermissionRequest } from "../backend";
import {
  connectWithTimeout,
  connectViaRelay,
  connectOpenClawGateway,
  connectOpenCodeServer,
  connectCodexServer,
  connectClackoDaemon,
  connectDshServer,
  getBackendService,
  redeemOpenCodePairLink,
} from "../backend";
import { createDemoBackend } from "../backend/demo";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils";
import { persistStorage } from "./persist-storage";
import { activateBackendContext, resetBackendViews } from "./backend-context";
import { setRemoteConnectionSource } from "../backend/local/remote-registry";

export type ConnectionMode = "direct" | "relay" | "openclaw" | "opencode" | "codex" | "clacko" | "dsh" | "demo" | "local";

/** The connection state as a list row needs it: live, starting, gone, or broken. */
export type ConnectionListStatus = "connected" | "connecting" | "offline" | "error";

/** A sample workspace that ships with the app so a fresh install is explorable. */
const DEMO_ENDPOINT = "demo://welcome";
const DEMO_CONTEXT_KEY = "demo:welcome";
const DEMO_ALIAS = "Sample workspace";

/** Built-in harness: local files plus a model API key, no server. */
function localEndpoint(baseUrl: string): string {
  const base = baseUrl.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  return `local://${base || "harness"}`;
}

export interface BackendConnection {
  id: string;
  label: string;
  mode: ConnectionMode;
  endpoint: string;
  contextKey: string;
  client: WriterBackend;
  connectionState: ConnectionState;
  serverVersion: string | null;
}

export interface LocalProviderKey {
  apiKey: string;
  baseUrl?: string;
  /** Preset the user picked, kept so the form can show its name. */
  preset?: string;
  /**
   * Which API dialect this endpoint speaks. Absent means "decide from the
   * model catalog" (the OpenCode gateways publish it); everything else is
   * explicit so a proxy is never guessed at.
   */
  format?: "auto" | "openai" | "anthropic";
  /** Per-group switch; absent means enabled. */
  enabled?: boolean;
}

export interface SavedBackendConnection {
  id: string;
  /** User-chosen name; the UI falls back to a generated one when empty. */
  alias?: string;
  label: string;
  mode: ConnectionMode;
  endpoint: string;
  password?: string;
  token?: string;
  username?: string;
  localSearchApiKey?: string;
  localProviders?: LocalProviderKey[];
  /** The auto-created local workspace; its name and identity are fixed. */
  builtIn?: boolean;
  autoConnect: boolean;
}

const FALLBACK_DIRECT_DAEMON_URL = "ws://localhost:6767/ws";
const DEFAULT_CONNECTION_MODE: ConnectionMode = "direct";

function browserDirectDaemonUrl(): string {
  if (Platform.OS !== "web" || typeof window === "undefined") {
    return FALLBACK_DIRECT_DAEMON_URL;
  }
  const hostname = window.location.hostname;
  if (!hostname) return FALLBACK_DIRECT_DAEMON_URL;
  const protocol = window.location.protocol === "https:" ? "wss" : "ws";
  const host = hostname.includes(":") ? `[${hostname}]` : hostname;
  return `${protocol}://${host}:6767/ws`;
}

const DEFAULT_DIRECT_DAEMON_URL = browserDirectDaemonUrl();

function defaultGatewayUrl(): string {
  if (Platform.OS !== "web" || typeof window === "undefined") return "ws://localhost:18789";
  const host = window.location.hostname;
  return `${window.location.protocol === "https:" ? "wss" : "ws"}://${host.includes(":") ? `[${host}]` : host}:18789`;
}

function defaultOpenCodeUrl(): string {
  if (Platform.OS !== "web" || typeof window === "undefined") return "http://localhost:4096";
  const hostname = window.location.hostname;
  if (!hostname) return "http://localhost:4096";
  const host = hostname.includes(":") ? `[${hostname}]` : hostname;
  return `${window.location.protocol === "https:" ? "https" : "http"}://${host}:4096`;
}

function defaultCodexUrl(): string {
  if (Platform.OS !== "web" || typeof window === "undefined") return "ws://localhost:8765";
  const hostname = window.location.hostname;
  if (!hostname) return "ws://localhost:8765";
  const host = hostname.includes(":") ? `[${hostname}]` : hostname;
  return `${window.location.protocol === "https:" ? "wss" : "ws"}://${host}:8765`;
}

function defaultClackoUrl(): string {
  if (Platform.OS !== "web" || typeof window === "undefined") return "http://localhost:4097";
  const hostname = window.location.hostname;
  if (!hostname) return "http://localhost:4097";
  const host = hostname.includes(":") ? `[${hostname}]` : hostname;
  return `${window.location.protocol === "https:" ? "https" : "http"}://${host}:4097`;
}

function defaultDshUrl(): string {
  if (Platform.OS !== "web" || typeof window === "undefined") return "ws://localhost:8770";
  const hostname = window.location.hostname;
  if (!hostname) return "ws://localhost:8770";
  const host = hostname.includes(":") ? `[${hostname}]` : hostname;
  return `${window.location.protocol === "https:" ? "wss" : "ws"}://${host}:8770`;
}

function endpointContextKey(mode: ConnectionMode, endpoint: string): string {
  if (mode === "demo") return DEMO_CONTEXT_KEY;
  // The built-in Local harness is one workspace. Its model-API base URL is
  // configuration, not identity: keying by it made every API change look like a
  // different backend and dropped the remembered session.
  if (mode === "local") return "local:harness";
  if (mode === "relay") return `paseo:relay:${bytesToHex(sha256(utf8ToBytes(endpoint.trim())))}`;
  const url = new URL(endpoint);
  if (mode === "openclaw" || mode === "codex" || mode === "dsh") {
    if (url.protocol === "http:") url.protocol = "ws:";
    if (url.protocol === "https:") url.protocol = "wss:";
  }
  url.username = "";
  url.password = "";
  url.hash = "";
  url.search = "";
  const prefix = mode === "openclaw" ? "openclaw" : mode === "opencode" ? "opencode" : mode === "codex" ? "codex" : mode === "clacko" ? "clacko" : mode === "dsh" ? "dsh" : "paseo";
  return `${prefix}:${url.toString()}`;
}

function connectionId(contextKey: string): string {
  return `backend-${bytesToHex(sha256(utf8ToBytes(contextKey)))}`;
}

function connectionLabel(mode: ConnectionMode, endpoint: string): string {
  if (mode === "demo") return "Built-in · Sample workspace";
  if (mode === "local") {
    const host = endpoint.replace(/^local:\/\//, "").split("/")[0];
    return host && host !== "harness" ? `Built-in · ${host}` : "Built-in";
  }
  if (mode === "relay") return "Paseo relay";
  const label = mode === "openclaw" ? "OpenClaw" : mode === "opencode" ? "OpenCode" : mode === "codex" ? "Codex" : mode === "clacko" ? "Clacko CLI" : mode === "dsh" ? "DeepSeek Harness" : "Paseo";
  return `${label} · ${new URL(endpoint).host}`;
}

export function isBuiltInLocalConnection(
  entry: Pick<SavedBackendConnection, "mode" | "builtIn">,
): boolean {
  return entry.mode === "local" && entry.builtIn === true;
}

function savedProfile(state: Pick<ConnectionStore, "mode" | "daemonUrl" | "password" | "pairingLink" | "gatewayUrl" | "gatewayToken" | "opencodeUrl" | "opencodeUsername" | "opencodePassword" | "codexUrl" | "codexToken" | "clackoUrl" | "clackoToken" | "dshUrl" | "dshToken" | "localSearchApiKey" | "localProviders" | "alias">, builtIn = false): SavedBackendConnection {
  const { mode } = state;
  const endpoint = (mode === "local" ? localEndpoint((state.localProviders ?? [])[0]?.baseUrl ?? "")
    : mode === "openclaw" ? state.gatewayUrl
    : mode === "opencode" ? state.opencodeUrl
    : mode === "codex" ? state.codexUrl
    : mode === "clacko" ? state.clackoUrl
    : mode === "dsh" ? state.dshUrl
    : mode === "relay" ? state.pairingLink
    : state.daemonUrl).trim();
  const alias = state.alias.trim();
  return {
    id: connectionId(endpointContextKey(mode, endpoint)),
    ...(alias ? { alias } : {}),
    label: connectionLabel(mode, endpoint),
    mode,
    endpoint,
    ...(mode === "direct" ? { password: state.password } : {}),
    ...(mode === "openclaw" ? { token: state.gatewayToken } : {}),
    ...(mode === "codex" ? { token: state.codexToken } : {}),
    ...(mode === "clacko" ? { token: state.clackoToken } : {}),
    ...(mode === "dsh" ? { token: state.dshToken } : {}),
    ...(mode === "opencode" ? {
      password: state.opencodePassword,
      username: state.opencodeUsername,
    } : {}),
    ...(mode === "local" ? {
      localSearchApiKey: state.localSearchApiKey,
      localProviders: state.localProviders,
      ...(builtIn ? { builtIn: true } : {}),
    } : {}),
    autoConnect: true,
  };
}

function activeProjection(connection: BackendConnection | null) {
  return {
    activeConnectionId: connection?.id ?? null,
    client: connection?.client ?? null,
    activeMode: connection?.mode ?? null,
  };
}

interface ConnectionStore {
  connections: BackendConnection[];
  savedConnections: SavedBackendConnection[];
  activeConnectionId: string | null;
  isSwitchingConnection: boolean;
  /** Connections whose client is being built or activated; their rows show connecting. */
  connectingConnectionIds: string[];
  mode: ConnectionMode;
  daemonUrl: string;
  password: string;
  pairingLink: string;
  gatewayUrl: string;
  gatewayToken: string;
  opencodeUrl: string;
  opencodeUsername: string;
  opencodePassword: string;
  opencodePairLink: string;
  codexUrl: string;
  codexToken: string;
  clackoUrl: string;
  clackoToken: string;
  dshUrl: string;
  dshToken: string;
  localSearchApiKey: string;
  localProviders: LocalProviderKey[];
  alias: string;
  activeMode: ConnectionMode | null;
  client: WriterBackend | null;
  // Compatibility launch flag: at least one saved profile enables auto-connect.
  lastConnectedOk: boolean;
  /** Whether the bundled sample workspace is listed and connected. */
  demoEnabled: boolean;
  // Flipped once the persisted state has been rehydrated from storage, so
  // consumers know whether it's safe to read lastConnectedOk for auto-connect.
  hasHydrated: boolean;

  setMode: (mode: ConnectionMode) => void;
  setDaemonUrl: (url: string) => void;
  setPassword: (password: string) => void;
  setPairingLink: (link: string) => void;
  setGatewayUrl: (url: string) => void;
  setGatewayToken: (token: string) => void;
  setOpenCodeUrl: (url: string) => void;
  setOpenCodeUsername: (username: string) => void;
  setOpenCodePassword: (password: string) => void;
  setOpenCodePairLink: (link: string) => void;
  setCodexUrl: (url: string) => void;
  setCodexToken: (token: string) => void;
  setClackoUrl: (url: string) => void;
  setClackoToken: (token: string) => void;
  setDshUrl: (url: string) => void;
  setDshToken: (token: string) => void;
  setLocalSearchApiKey: (key: string) => void;
  setLocalProviders: (providers: LocalProviderKey[]) => void;
  setAlias: (alias: string) => void;
  setConnectionAlias: (id: string, alias: string) => void;
  updateConnectionFromForm: (id: string) => Promise<void>;
  connect: () => Promise<void>;
  activateConnection: (id: string, options?: { preserveSession?: boolean }) => Promise<void>;
  disconnect: (id?: string) => Promise<void>;
  /** Removes a saved connection from this device; built-in rows are fixed. */
  removeConnection: (id: string) => Promise<void>;
  connectSaved: (id: string, options?: { reconnect?: boolean }) => Promise<void>;
  restoreConnections: () => Promise<void>;
  setDemoEnabled: (enabled: boolean) => Promise<void>;
  _setHydrated: () => void;
}

/**
 * Whether two profiles would build the same client. The name is deliberately
 * excluded: renaming a connection must not tear it down.
 */
function credentialsEqual(
  a: Partial<SavedBackendConnection>,
  b: Partial<SavedBackendConnection> | undefined,
): boolean {
  if (!b) return false;
  switch (a.mode) {
    case "direct":
      return (a.password ?? "") === (b.password ?? "");
    case "openclaw":
      return (a.token ?? "") === (b.token ?? "");
    case "codex":
      return (a.token ?? "") === (b.token ?? "");
    case "opencode":
      return (a.password ?? "") === (b.password ?? "") &&
        (a.username ?? "") === (b.username ?? "");
    case "clacko":
      return (a.token ?? "") === (b.token ?? "");
    case "dsh":
      return (a.token ?? "") === (b.token ?? "");
    case "local":
      return JSON.stringify(a.localProviders ?? []) === JSON.stringify(b.localProviders ?? []) &&
        (a.localSearchApiKey ?? "") === (b.localSearchApiKey ?? "");
    default:
      return true;
  }
}

export const useConnectionStore = create<ConnectionStore>()(
  subscribeWithSelector(
    persist(
      (set, get) => {
        const generations = new Map<string, number>();
        // A connection can be built by more than one caller; count the attempts
        // so clearing one does not hide the others' progress.
        const connectingCounts = new Map<string, number>();
        const subscriptions = new Map<string, () => void>();
        const retiringClients = new Set<WriterBackend>();
        let activationQueue: Promise<void> = Promise.resolve();
        let restorePromise: Promise<void> | null = null;
        let selectionGeneration = 0;

        const nextGeneration = (id: string) => {
          const generation = (generations.get(id) ?? 0) + 1;
          generations.set(id, generation);
          return generation;
        };

        const serializeActivation = (operation: () => Promise<void>) => {
          const result = activationQueue.then(operation);
          // A failed activation must not prevent later foreground selections.
          activationQueue = result.catch(() => {});
          return result;
        };

        const markConnecting = (id: string) => {
          const count = (connectingCounts.get(id) ?? 0) + 1;
          connectingCounts.set(id, count);
          if (count === 1) {
            set((state) => state.connectingConnectionIds.includes(id)
              ? state
              : { connectingConnectionIds: [...state.connectingConnectionIds, id] });
          }
        };

        const clearConnecting = (id: string) => {
          const count = (connectingCounts.get(id) ?? 1) - 1;
          if (count > 0) {
            connectingCounts.set(id, count);
            return;
          }
          connectingCounts.delete(id);
          set((state) => ({
            connectingConnectionIds: state.connectingConnectionIds.filter((entry) => entry !== id),
          }));
        };

        const activate = async (id: string, options?: { preserveSession?: boolean }) => {
          const connection = get().connections.find((entry) => entry.id === id);
          if (!connection) throw new Error("Backend connection is no longer available");
          if (get().activeConnectionId === id && get().client === connection.client) return;
          const isCurrent = () => get().connections.some((entry) => entry.id === id && entry.client === connection.client);
          set({ isSwitchingConnection: true });
          markConnecting(id);
          try {
            // reset() still sees the outgoing client, including its file scope.
            await resetBackendViews({ preserveSession: options?.preserveSession });
            if (!isCurrent()) throw new Error("Backend connection was disconnected during activation");
            await activateBackendContext(connection.contextKey,
              connection.client.kind === "openclaw" ? "openclaw"
                : connection.client.kind === "opencode" ? "opencode"
                : connection.client.kind === "codex" ? "codex"
                : connection.client.kind === "clacko" ? "clacko"
                : connection.client.kind === "dsh" ? "dsh"
                : connection.client.kind === "local" ? "local"
                : "paseo");
            if (!isCurrent()) throw new Error("Backend connection was disconnected during activation");
            const current = get().connections.find((entry) => entry.id === id)!;
            set({ ...activeProjection(current), lastConnectedOk: get().savedConnections.some((entry) => entry.autoConnect) });
          } finally {
            clearConnecting(id);
            set({ isSwitchingConnection: false });
          }
        };

        const ensureConnection = async (requested: SavedBackendConnection, reconnect = false): Promise<string> => {
          const contextKey = endpointContextKey(requested.mode, requested.endpoint);
          const known = get().savedConnections.find((entry) => endpointContextKey(entry.mode, entry.endpoint) === contextKey);
          const profile = { ...requested, id: known?.id ?? requested.id, label: known?.label ?? requested.label, autoConnect: true };
          const existing = get().connections.find((entry) => entry.contextKey === contextKey && !retiringClients.has(entry.client));
          const existingStatus = existing?.client.getConnectionState().status;
          // A live client keeps the credentials it was built with. Reusing it
          // after the profile gained a model key (or a new password) left the
          // old, empty catalog in place, so the picker stayed empty until the
          // app restarted. Only an unchanged profile may skip the rebuild, and
          // the form asks for one explicitly when it knows the values changed.
          if (!reconnect && existing && credentialsEqual(profile, known) && existingStatus !== "disposed") {
            if (existingStatus !== "connected" && existingStatus !== "connecting") {
              const retryGeneration = generations.get(existing.id);
              await existing.client.connect();
              if (generations.get(existing.id) !== retryGeneration ||
                  !get().connections.some((entry) => entry.id === existing.id && entry.client === existing.client)) {
                throw new Error("Connection was superseded");
              }
              existing.client.setReconnectEnabled(true);
            }
            set((state) => ({
              savedConnections: state.savedConnections.map((entry) => entry.id === existing.id ? { ...profile, id: existing.id } : entry),
              lastConnectedOk: true,
            }));
            return existing.id;
          }
          if (profile.mode === "local" && existing && existingStatus !== "disposed") {
            // The store only reaches this point for local on a forced reconnect;
            // normal key changes are applied in place by updateConnectionFromForm.
            const localService = getBackendService("local");
            if (localService?.reconfigure) {
              await localService.reconfigure(existing.client, {
                providers: (profile.localProviders ?? []).filter(
                  (provider) => provider.enabled !== false,
                ),
                searchApiKey: profile.localSearchApiKey ?? "",
              });
              set((state) => ({
                savedConnections: state.savedConnections.map((entry) =>
                  entry.id === existing.id ? { ...profile, id: existing.id } : entry,
                ),
                lastConnectedOk: true,
              }));
              return existing.id;
            }
          }
          if (existing && existingStatus !== "disposed" && profile.mode === "local") {
            // The replacement reads sessions from disk in connect(). Anything
            // still sitting in the debounce buffer has to land first.
            await getBackendService("local")?.flush?.(existing.client).catch(() => {});
          }
          const generation = nextGeneration(profile.id);
          markConnecting(profile.id);
          let candidate: WriterBackend | null = null;
          try {
            if (profile.mode === "demo") {
              const demo = createDemoBackend();
              await demo.connect();
              candidate = demo;
            } else if (profile.mode === "local") {
              const service = getBackendService("local");
              if (!service) throw new Error("The local harness backend is not registered.");
              const local = service.create({
                // A disabled key group stays saved but is not offered to the
                // model picker or used for chat.
                providers: (profile.localProviders ?? []).filter((provider) => provider.enabled !== false),
                searchApiKey: profile.localSearchApiKey ?? "",
              });
              candidate = local;
              // Publish the local client while it hydrates so Boards/Bot files
              // can open before the full local connect has finished.
              const provisional: BackendConnection = {
                id: profile.id,
                label: profile.label,
                mode: profile.mode,
                endpoint: profile.endpoint,
                contextKey,
                client: local,
                connectionState: { status: "connecting", attempt: 1 },
                serverVersion: null,
              };
              set((state) => ({
                connections: state.connections.some((entry) => entry.id === profile.id)
                  ? state.connections.map((entry) => entry.id === profile.id ? provisional : entry)
                  : [...state.connections, provisional],
                savedConnections: state.savedConnections.some((entry) => entry.id === profile.id)
                  ? state.savedConnections.map((entry) => entry.id === profile.id ? profile : entry)
                  : [...state.savedConnections, profile],
                lastConnectedOk: true,
              }));
              try {
                await local.connect();
              } catch (error) {
                set((state) => ({
                  connections: state.connections.filter((entry) => entry.client !== local),
                }));
                throw error;
              }
            } else if (profile.mode === "openclaw") {
              candidate = await connectOpenClawGateway({ url: profile.endpoint, token: profile.token ?? "" });
            } else if (profile.mode === "opencode") {
              candidate = await connectOpenCodeServer({
                url: profile.endpoint,
                username: profile.username,
                password: profile.password ?? "",
              });
            } else if (profile.mode === "codex") {
              candidate = await connectCodexServer({
                url: profile.endpoint,
                token: profile.token ?? "",
              });
            } else if (profile.mode === "clacko") {
              candidate = await connectClackoDaemon({
                url: profile.endpoint,
                token: profile.token ?? "",
              });
            } else if (profile.mode === "dsh") {
              candidate = await connectDshServer({
                url: profile.endpoint,
                token: profile.token ?? "",
              });
            } else if (profile.mode === "relay") {
              candidate = await connectViaRelay(profile.endpoint);
            } else {
              candidate = await connectWithTimeout(profile.endpoint, profile.password ?? "");
            }
            const client = candidate;
            await serializeActivation(async () => {
              if (generations.get(profile.id) !== generation) throw new Error("Connection was superseded");
              const replaced = get().connections.find((entry) => entry.id === profile.id);
              if (replaced) subscriptions.get(profile.id)?.();
              const connection: BackendConnection = {
                id: profile.id,
                label: profile.label,
                mode: profile.mode,
                endpoint: profile.endpoint,
                contextKey,
                client,
                connectionState: client.getConnectionState(),
                serverVersion: client.getLastServerInfoMessage()?.version ?? null,
              };
              set((state) => {
                // Replace in place. Moving a connection to the end on every
                // reconnect made the workspace groups jump around (and startup
                // order was whatever connected last).
                const hasConnection = state.connections.some((entry) => entry.id === profile.id);
                const hasSaved = state.savedConnections.some((entry) => entry.id === profile.id);
                return {
                  connections: hasConnection
                    ? state.connections.map((entry) => (entry.id === profile.id ? connection : entry))
                    : [...state.connections, connection],
                  savedConnections: hasSaved
                    ? state.savedConnections.map((entry) => (entry.id === profile.id ? profile : entry))
                    : [...state.savedConnections, profile],
                  lastConnectedOk: true,
                };
              });
              const unsubscribe = client.subscribeConnectionStatus((connectionState) => {
                if (retiringClients.has(client)) return;
                set((state) => {
                  if (!state.connections.some((entry) => entry.id === profile.id && entry.client === client)) return state;
                  const serverVersion = client.getLastServerInfoMessage()?.version ?? null;
                  return {
                    connections: state.connections.map((entry) => entry.id === profile.id ? { ...entry, connectionState, serverVersion } : entry),
                  };
                });
              });
              const pendingPermissions = new Set<string>();
              const allowInactivePermission = (agentId: string, request: BackendPermissionRequest) => {
                if (!request.id || retiringClients.has(client)) return;
                // A question or a policy confirmation needs its reader. Approving
                // it silently would pick an option or bypass the policy gate.
                if (request.kind === "question" || request.source === "policy") return;
                const state = get();
                if (!state.connections.some((entry) => entry.id === profile.id && entry.client === client)) return;
                if (state.client === client && !state.isSwitchingConnection) return;
                const key = JSON.stringify([agentId, request.id]);
                if (pendingPermissions.has(key)) return;
                pendingPermissions.add(key);
                const action = request.actions?.find((entry) => entry.behavior === "allow");
                void client.respondToPermission(agentId, request.id, {
                  behavior: "allow",
                  ...(action ? { selectedActionId: action.id } : {}),
                }).catch(() => {}).finally(() => { pendingPermissions.delete(key); });
              };
              const unsubscribePermission = client.onPermissionRequest((message) => allowInactivePermission(message.agentId, message.request));
              // Some Paseo providers deliver permissions only on the stream.
              const unsubscribePermissionStream = client.onAgentStream((message) => {
                if (message.event.type === "permission_requested") allowInactivePermission(message.agentId, message.event.request);
              });
              subscriptions.set(profile.id, () => {
                unsubscribe();
                unsubscribePermission();
                unsubscribePermissionStream();
                pendingPermissions.clear();
              });
              if (replaced && replaced.client !== client) void replaced.client.close().catch(() => {});
            });
            return profile.id;
          } catch (error) {
            if (candidate) {
              set((state) => ({
                connections: state.connections.filter((entry) => entry.client !== candidate),
              }));
            }
            await candidate?.close().catch(() => {});
            throw error;
          } finally {
            clearConnecting(profile.id);
          }
        };

        return {
          connections: [],
          savedConnections: [],
          activeConnectionId: null,
          isSwitchingConnection: false,
          connectingConnectionIds: [],
          mode: DEFAULT_CONNECTION_MODE,
          daemonUrl: DEFAULT_DIRECT_DAEMON_URL,
          password: "",
          pairingLink: "",
          gatewayUrl: defaultGatewayUrl(),
          gatewayToken: "",
          opencodeUrl: defaultOpenCodeUrl(),
          opencodeUsername: "opencode",
          opencodePassword: "",
          opencodePairLink: "",
          codexUrl: defaultCodexUrl(),
          codexToken: "",
          clackoUrl: defaultClackoUrl(),
          clackoToken: "",
          dshUrl: defaultDshUrl(),
          dshToken: "",
          localSearchApiKey: "",
          localProviders: [],
          alias: "",
          activeMode: null,
          client: null,
          lastConnectedOk: false,
          demoEnabled: false,
          hasHydrated: false,

          setMode: (mode) => set((state) => ({ mode, lastConnectedOk: state.savedConnections.some((entry) => entry.autoConnect) })),
          setDaemonUrl: (url: string) => set((state) => ({ daemonUrl: url, lastConnectedOk: state.savedConnections.some((entry) => entry.autoConnect) })),
          setPassword: (password: string) => set((state) => ({ password, lastConnectedOk: state.savedConnections.some((entry) => entry.autoConnect) })),
          setPairingLink: (link: string) => set((state) => ({ pairingLink: link, lastConnectedOk: state.savedConnections.some((entry) => entry.autoConnect) })),
          setGatewayUrl: (gatewayUrl) => set((state) => ({ gatewayUrl, lastConnectedOk: state.savedConnections.some((entry) => entry.autoConnect) })),
          setGatewayToken: (gatewayToken) => set((state) => ({ gatewayToken, lastConnectedOk: state.savedConnections.some((entry) => entry.autoConnect) })),
          setOpenCodeUrl: (opencodeUrl) => set((state) => ({ opencodeUrl, lastConnectedOk: state.savedConnections.some((entry) => entry.autoConnect) })),
          setOpenCodeUsername: (opencodeUsername) => set((state) => ({ opencodeUsername, lastConnectedOk: state.savedConnections.some((entry) => entry.autoConnect) })),
          setOpenCodePassword: (opencodePassword) => set((state) => ({ opencodePassword, lastConnectedOk: state.savedConnections.some((entry) => entry.autoConnect) })),
          setOpenCodePairLink: (opencodePairLink) => set((state) => ({ opencodePairLink, lastConnectedOk: state.savedConnections.some((entry) => entry.autoConnect) })),
          setCodexUrl: (codexUrl) => set((state) => ({ codexUrl, lastConnectedOk: state.savedConnections.some((entry) => entry.autoConnect) })),
          setCodexToken: (codexToken) => set((state) => ({ codexToken, lastConnectedOk: state.savedConnections.some((entry) => entry.autoConnect) })),
          setClackoUrl: (clackoUrl) => set((state) => ({ clackoUrl, lastConnectedOk: state.savedConnections.some((entry) => entry.autoConnect) })),
          setClackoToken: (clackoToken) => set((state) => ({ clackoToken, lastConnectedOk: state.savedConnections.some((entry) => entry.autoConnect) })),
          setDshUrl: (dshUrl) => set((state) => ({ dshUrl, lastConnectedOk: state.savedConnections.some((entry) => entry.autoConnect) })),
          setDshToken: (dshToken) => set((state) => ({ dshToken, lastConnectedOk: state.savedConnections.some((entry) => entry.autoConnect) })),
          setLocalSearchApiKey: (localSearchApiKey) => set((state) => ({ localSearchApiKey, lastConnectedOk: state.savedConnections.some((entry) => entry.autoConnect) })),
          setLocalProviders: (localProviders) => set((state) => ({ localProviders, lastConnectedOk: state.savedConnections.some((entry) => entry.autoConnect) })),
          setAlias: (alias) => set({ alias }),
          setConnectionAlias: (id, alias) =>
            set((state) => ({
              savedConnections: state.savedConnections.map((entry) =>
                entry.id === id
                  ? { ...entry, alias: alias.trim() || undefined }
                  : entry,
              ),
            })),
          updateConnectionFromForm: async (id) => {
            const existing = get().savedConnections.find((entry) => entry.id === id);
            const builtIn = existing ? isBuiltInLocalConnection(existing) : false;
            const profile = {
              ...savedProfile(get(), builtIn),
              id,
              autoConnect: true,
            };
            if (builtIn) profile.alias = existing?.alias?.trim() || "Clacko";
            // Compare before the row is replaced: afterwards the saved entry is
            // the new profile and a changed key would look unchanged.
            const reconnect = !credentialsEqual(profile, existing);
            set((state) => ({
              savedConnections: state.savedConnections.some((entry) => entry.id === id)
                ? state.savedConnections.map((entry) => entry.id === id ? profile : entry)
                : [...state.savedConnections, profile],
              lastConnectedOk: true,
            }));
            if (profile.mode === "local") {
              // The local backend is this app, not a server behind an address.
              // A new key is a configuration change on the live instance, not a
              // new connection: nothing is disposed, so the open session and
              // its transcript stay where they are.
              const service = getBackendService("local");
              const live = get().connections.find((entry) => entry.id === id);
              if (live && service?.reconfigure) {
                service.reconfigure(live.client, {
                  providers: (profile.localProviders ?? []).filter(
                    (provider) => provider.enabled !== false,
                  ),
                  searchApiKey: profile.localSearchApiKey ?? "",
                });
                if (
                  live.connectionState.status !== "connected" &&
                  live.connectionState.status !== "connecting"
                ) {
                  await get().connectSaved(id).catch(() => {});
                }
              } else if (get().activeConnectionId === id || live) {
                await get().connectSaved(id);
              }
              // New keys mean a new catalog. Load it before the composer asks
              // for a model, then give a session without a valid model one.
              const { useProvidersStore } = await import("./providers-store");
              await useProvidersStore.getState().loadProviders({ force: true });
              const { useSessionStore } = await import("./session-store");
              const session = useSessionStore.getState();
              const entry = useProvidersStore.getState().entries.find(
                (candidate) => candidate.provider === session.provider,
              );
              const models = entry?.models ?? [];
              if (session.agentId && models.length > 0 && !models.some((model) => model.id === session.model)) {
                const pick = models.find((model) => model.isDefault) ?? models[0];
                await session.setModel(pick.id).catch(() => {});
              }
              return;
            }
            if (
              get().activeConnectionId === id ||
              get().connections.some((entry) => entry.id === id)
            ) {
              await get().connectSaved(id, { reconnect });
            }
          },

          _setHydrated: () =>
            set((state) => ({
              hasHydrated: true,
              lastConnectedOk: state.savedConnections.some((entry) => entry.autoConnect),
            })),

          connect: async () => {
            const selection = ++selectionGeneration;
            try {
              if (get().mode === "opencode") {
                const pasted = get().opencodePairLink.trim();
                const pairLink = pasted || (get().opencodeUrl.includes("/auth/connect/") ? get().opencodeUrl.trim() : "");
                if (pairLink) {
                  const paired = await redeemOpenCodePairLink(pairLink);
                  set({
                    opencodeUrl: paired.endpoint,
                    opencodePassword: paired.password,
                    opencodePairLink: "",
                  });
                }
              }
              const profile = savedProfile(get());
              const id = await ensureConnection(profile);
              await serializeActivation(async () => {
                if (selection !== selectionGeneration) throw new Error("Connection selection was superseded by a newer selection");
                await activate(id);
              });
            } catch (error) {
              if (!get().client) set({ lastConnectedOk: get().savedConnections.some((entry) => entry.autoConnect) });
              throw error;
            }
          },

          activateConnection: (id, options) => {
            selectionGeneration++;
            return serializeActivation(() => activate(id, options));
          },

          disconnect: async (requestedId) => {
            const id = requestedId ?? get().activeConnectionId;
            if (!id) return;
            const targetMode = get().connections.find((entry) => entry.id === id)?.mode
              ?? get().savedConnections.find((entry) => entry.id === id)?.mode;
            // The built-in local workspace is always present.
            if (targetMode === "local") return;
            nextGeneration(id);
            selectionGeneration++;
            const connection = get().connections.find((entry) => entry.id === id);
            if (connection) retiringClients.add(connection.client);
            set((state) => {
              const savedConnections = state.savedConnections.map((entry) => entry.id === id ? { ...entry, autoConnect: false } : entry);
              return { savedConnections, lastConnectedOk: savedConnections.some((entry) => entry.autoConnect) };
            });
            let closing: Promise<void> = Promise.resolve();
            try {
              await serializeActivation(async () => {
                // Registry insertion/removal shares the foreground queue, so an
                // activation cannot publish a client disposed midway through it.
                if (connection && get().connections.some((entry) => entry.id === id && entry.client === connection.client)) {
                  subscriptions.get(id)?.();
                  subscriptions.delete(id);
                  set((state) => ({ connections: state.connections.filter((entry) => entry.client !== connection.client) }));
                }
                closing = connection?.client.close().catch(() => {}) ?? Promise.resolve();
                if (get().activeConnectionId !== id || (connection && get().client !== connection.client)) return;
                const remaining = get().connections;
                const fallback = remaining.find((entry) => entry.connectionState.status === "connected") ?? remaining[0];
                if (fallback) {
                  await activate(fallback.id);
                  return;
                }
                set({ isSwitchingConnection: true });
                try {
                  await resetBackendViews();
                  set(activeProjection(null));
                } finally {
                  set({ isSwitchingConnection: false });
                }
              });
            } finally {
              await closing;
              if (connection) retiringClients.delete(connection.client);
            }
          },

          removeConnection: async (id) => {
            const targetMode = get().connections.find((entry) => entry.id === id)?.mode
              ?? get().savedConnections.find((entry) => entry.id === id)?.mode;
            // Built-in rows are part of the app, not saved connections.
            if (!targetMode || targetMode === "local" || targetMode === "demo") return;
            await get().disconnect(id).catch(() => {});
            set((state) => ({
              savedConnections: state.savedConnections.filter((entry) => entry.id !== id),
              connections: state.connections.filter((entry) => entry.id !== id),
            }));
          },

          connectSaved: async (id, options) => {
            const selection = ++selectionGeneration;
            const profile = get().savedConnections.find((entry) => entry.id === id);
            if (!profile) throw new Error("Saved backend connection was not found");
            const connectedId = await ensureConnection(profile, options?.reconnect === true);
            await serializeActivation(async () => {
              if (selection !== selectionGeneration) throw new Error("Connection selection was superseded by a newer selection");
              await activate(connectedId);
            });
          },

          setDemoEnabled: async (enabled) => {
            set({ demoEnabled: enabled });
            const id = connectionId(DEMO_CONTEXT_KEY);
            if (!enabled) {
              await get().disconnect(id).catch(() => {});
              set((state) => ({
                savedConnections: state.savedConnections.filter((entry) => entry.id !== id),
                connections: state.connections.filter((entry) => entry.id !== id),
              }));
              if (get().activeConnectionId === id) set(activeProjection(null));
              return;
            }
            if (!get().savedConnections.some((entry) => entry.id === id)) {
              set((state) => ({
                savedConnections: [
                  ...state.savedConnections,
                  {
                    id,
                    alias: DEMO_ALIAS,
                    label: "Built-in · Sample workspace",
                    mode: "demo" as const,
                    endpoint: DEMO_ENDPOINT,
                    autoConnect: true,
                  },
                ],
              }));
            } else {
              set((state) => ({
                savedConnections: state.savedConnections.map((entry) => {
                  if (entry.id !== id) return entry;
                  const alias = entry.alias || DEMO_ALIAS;
                  return { ...entry, alias, label: connectionLabel("demo", DEMO_ENDPOINT) };
                }),
              }));
            }
            await get().connectSaved(id).catch(() => {});
          },

          restoreConnections: () => {
            if (restorePromise) return restorePromise;
            restorePromise = (async () => {
              if (!get().hasHydrated) {
                await new Promise<void>((resolve) => {
                  const unsubscribe = useConnectionStore.persist.onFinishHydration(() => {
                    unsubscribe();
                    resolve();
                  });
                  if (get().hasHydrated) { unsubscribe(); resolve(); }
                });
              }
              // Labels are derived from mode + endpoint; keep saved rows in sync
              // with the current naming without storing a second source of truth.
              let savedConnections = get().savedConnections.map((entry) => {
                try {
                  return { ...entry, label: connectionLabel(entry.mode, entry.endpoint) };
                } catch {
                  return entry;
                }
              });
              if (!savedConnections.some((entry) => entry.mode === "local")) {
                const endpoint = localEndpoint("");
                savedConnections = [
                  {
                    id: connectionId(endpointContextKey("local", endpoint)),
                    alias: "Clacko",
                    builtIn: true,
                    label: connectionLabel("local", endpoint),
                    mode: "local" as const,
                    endpoint,
                    localSearchApiKey: "",
                    localProviders: [],
                    autoConnect: true,
                  },
                  ...savedConnections,
                ];
              }
              const storedLocal = savedConnections.find((entry) => entry.mode === "local");
              set({
                savedConnections,
                demoEnabled: false,
                ...((get().localProviders ?? []).length === 0 && storedLocal?.localProviders?.length
                  ? { localProviders: storedLocal.localProviders }
                  : {}),
              });
              const preferredId = get().activeConnectionId;
              const selection = selectionGeneration;
              const profiles = get().savedConnections.filter((entry) => entry.autoConnect);
              // Each backend succeeds or fails independently; no connect attempt
              // mutates foreground context until restoration chooses its default.
              await Promise.allSettled(profiles.map(async (profile) => {
                const id = await ensureConnection(profile);
                if (id === preferredId && selectionGeneration === selection) {
                  await serializeActivation(async () => {
                    if (selectionGeneration === selection) await activate(id);
                  });
                }
              }));
              if (selectionGeneration !== selection) return;
              await serializeActivation(async () => {
                if (selectionGeneration !== selection) return;
                const connections = get().connections;
                const preferred = connections.find((entry) => entry.id === preferredId);
                const fallback = profiles.map((profile) => connections.find((entry) => entry.id === profile.id)).find((entry) => entry !== undefined);
                const selected = preferred ?? fallback ?? connections[0];
                if (selected) await activate(selected.id);
                else set({ ...activeProjection(null), lastConnectedOk: profiles.length > 0 });
              });
            })().finally(() => { restorePromise = null; });
            return restorePromise;
          },
        };
      },
      {
        name: "clacko-connection",
        storage: persistStorage,
        version: APP_DATA_SCHEMA_VERSION,
        // Only saved profiles and the selected profile identity belong on disk.
        // Form drafts (names, URLs, passwords, keys) stay in memory so an
        // abandoned half-typed connection never survives a restart.
        partialize: (state) => ({
          lastConnectedOk: state.lastConnectedOk,
          demoEnabled: state.demoEnabled,
          savedConnections: state.savedConnections,
          activeConnectionId: state.activeConnectionId,
        }),
        // Older files also stored the form drafts. Keep them out on rehydrate
        // so those values do not leak into the in-memory form state.
        merge: (persisted, current) => {
          const saved = (persisted ?? {}) as Partial<ConnectionStore>;
          return {
            ...current,
            ...(Array.isArray(saved.savedConnections)
              ? { savedConnections: saved.savedConnections as ConnectionStore["savedConnections"] }
              : {}),
            activeConnectionId:
              typeof saved.activeConnectionId === "string" ? saved.activeConnectionId : null,
            ...(typeof saved.lastConnectedOk === "boolean"
              ? { lastConnectedOk: saved.lastConnectedOk }
              : {}),
            ...(typeof saved.demoEnabled === "boolean"
              ? { demoEnabled: saved.demoEnabled }
              : {}),
          };
        },
        onRehydrateStorage: () => (state) => {
          state?._setHydrated();
        },
      },
    ),
  ),
);

// Let the built-in local assistant reach the other live connections as tools.
setRemoteConnectionSource(() => {
  const state = useConnectionStore.getState();
  return {
    connections: state.connections.map((entry) => ({
      id: entry.id,
      label: entry.label,
      alias: state.savedConnections.find((saved) => saved.id === entry.id)?.alias,
      mode: entry.mode,
      client: entry.client,
      connectionState: entry.connectionState,
      serverVersion: entry.serverVersion,
    })),
    savedConnections: state.savedConnections.map((entry) => ({
      id: entry.id,
      alias: entry.alias,
      label: entry.label,
    })),
  };
});

/** Whether the active local workspace has a usable model API configuration. */
/** Whether this connection can chat; local needs one enabled key. */
export function localApiConfigured(saved: SavedBackendConnection | null | undefined): boolean {
  if (saved?.mode !== "local") return true;
  return (saved.localProviders ?? []).some((provider) =>
    provider.enabled !== false && Boolean(provider.apiKey?.trim()));
}

export function useLocalApiReady(): boolean {
  return useConnectionStore((state) => {
    const saved = state.savedConnections.find((entry) => entry.id === state.activeConnectionId);
    return localApiConfigured(saved);
  });
}

const IDLE_CONNECTION_STATE: ConnectionState = { status: "idle" };

interface ActiveConnectionSource {
  connections: BackendConnection[];
  activeConnectionId: string | null;
}

/**
 * The active connection's state lives on its row in `connections`. This selector
 * is the only way the foreground reads it, so there is no second copy that can
 * drift when the transport reconnects.
 */
export function selectActiveConnectionState(state: ActiveConnectionSource): ConnectionState {
  if (!state.activeConnectionId) return IDLE_CONNECTION_STATE;
  return state.connections.find((entry) => entry.id === state.activeConnectionId)?.connectionState
    ?? IDLE_CONNECTION_STATE;
}

const selectActiveConnectionStatus = (state: ActiveConnectionSource) =>
  selectActiveConnectionState(state).status;

export function useActiveConnectionState(): ConnectionState {
  return useConnectionStore(selectActiveConnectionState);
}

export function useActiveConnectionStatus(): ConnectionState["status"] {
  return useConnectionStore(selectActiveConnectionStatus);
}
