import { Platform } from "react-native";
import { createClackoWebSocket } from "../../../modules/clacko-websocket";
import type { ConnectionState } from "../types";
import { asRecord, asString, CodexRpcError, isRecord } from "./wire";

/** The subset shared by browser WebSocket and React Native WebSocket. */
export interface CodexWebSocket {
  readonly readyState: number;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: (() => void) | null;
  onclose: ((event: { code: number; reason?: string }) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface CodexConnectionOptions {
  url: string;
  token?: string;
  timeoutMs?: number;
  requestTimeoutMs?: number;
  reconnectEnabled?: boolean;
  webSocketFactory?: (url: string, headers: Record<string, string>) => CodexWebSocket;
}

export type CodexServerRequestHandler = (
  method: string,
  params: Record<string, unknown>,
  rpcId: number | string,
) => Promise<unknown> | unknown;

const MAX_TIMER_MS = 2_147_483_647;

function timeout(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value <= 0 || value > MAX_TIMER_MS) {
    throw new Error("Codex timeout must be a positive number of milliseconds within the timer range.");
  }
  return value;
}

function cleanSocketDetail(detail: string | undefined): string {
  const clean = (detail ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  return clean.length > 180 ? `${clean.slice(0, 177)}...` : clean;
}

/** SocketRocket/OkHttp surface the rejected HTTP handshake status in the close reason. */
function handshakeStatusFromReason(reason: string): number | null {
  if (!reason) return null;
  const explicit = reason.match(/(?:response code[^0-9]*|status(?: code)?\s*[:=]?\s*|HTTP(?:\/[\d.]+)?\s+)([1-5]\d{2})\b/i);
  if (explicit) return Number(explicit[1]);
  if (/\bunauthori[sz]ed\b|invalid token|token.*(?:invalid|expired)/i.test(reason)) return 401;
  if (/\bforbidden\b/i.test(reason)) return 403;
  return null;
}

/**
 * Turn a native WebSocket failure into an actionable error. The JS WebSocket
 * only emits a bare error event; the useful localized reason arrives in the
 * close event. We deliberately do not assume a token mismatch just because a
 * token was supplied: a network failure must read as a network failure.
 */
function describeSocketFailure(
  url: string,
  hasToken: boolean,
  detail: string | undefined,
  closeCode?: number,
): CodexRpcError {
  const clean = cleanSocketDetail(detail);
  const serverSaid = clean ? ` Server said: ${clean}` : "";
  const status = handshakeStatusFromReason(clean);

  if (status === 401) {
    const message = hasToken
      ? `Codex rejected the token (HTTP 401). Re-enter the token exactly as stored in --ws-token-file; if the app-server was restarted, the file may contain a new token.${serverSaid}`
      : `Codex requires a token (HTTP 401). Enter the token from --ws-token-file.${serverSaid}`;
    return new CodexRpcError("CONNECTION_DENIED", message);
  }
  if (status === 403) {
    return new CodexRpcError(
      "CONNECTION_DENIED",
      `Codex rejected the WebSocket handshake (HTTP 403). Its WebSocket listener refuses any request with an Origin header; update the app to a build that uses the native client without Origin.${serverSaid}`,
    );
  }
  if (status !== null && status !== 101) {
    return new CodexRpcError(
      "CONNECTION_ERROR",
      `Codex app-server answered HTTP ${status} to the WebSocket handshake. Check that the server URL points to codex app-server.${serverSaid}`,
    );
  }
  if (closeCode === 1008 || closeCode === 4401 || closeCode === 4403) {
    const message = hasToken
      ? `Codex rejected the WebSocket connection (${closeCode}). Check that the token matches --ws-auth.${serverSaid}`
      : `Codex closed the WebSocket (${closeCode}). This server likely requires a token; enter the token from --ws-token-file.${serverSaid}`;
    return new CodexRpcError("CONNECTION_DENIED", message);
  }

  const looksLikeNetwork =
    !clean ||
    /time[ds]? ?out|timed out|could not connect|cannot connect|unreachable|offline|network connection|connection refused|no route to host|host is down|dns|resolve|ssl|tls|certificate|not connected to the internet/i.test(clean);
  if (looksLikeNetwork) {
    return new CodexRpcError(
      "CONNECTION_ERROR",
      `Could not reach Codex at ${url}. Check that this device can reach the computer (same Wi-Fi or VPN/Tailscale), that the port is open, and that codex app-server is listening on 0.0.0.0.${serverSaid}`,
    );
  }
  return new CodexRpcError(
    "CONNECTION_ERROR",
    `Could not connect to Codex at ${url}. If the server is reachable, check the token from --ws-token-file; otherwise check the network path and listener.${serverSaid}`,
  );
}

export function normalizeCodexUrl(input: string): string {
  const raw = input.trim();
  if (!raw) throw new Error("Enter the Codex app-server URL.");
  const withScheme = /^[a-z][a-z\d+.-]*:\/\//i.test(raw) ? raw : `ws://${raw}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error("Enter a valid Codex URL, such as ws://localhost:8765.");
  }
  if (url.protocol === "http:") url.protocol = "ws:";
  if (url.protocol === "https:") url.protocol = "wss:";
  if (url.protocol !== "ws:" && url.protocol !== "wss:") {
    throw new Error("Codex server URLs must start with ws:// or wss://.");
  }
  if (!url.hostname) throw new Error("The Codex server URL is missing a host.");
  url.username = "";
  url.password = "";
  url.hash = "";
  url.search = "";
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`;
}

type Listener<T> = (value: T) => void;

type PendingRequest = {
  method: string;
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
};

type ConnectionWait = {
  promise: Promise<void>;
  resolve(): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
};

/** WebSocket JSON-RPC transport for `codex app-server --listen ws://...`. */
export class CodexTransport {
  readonly kind = "codex" as const;
  readonly url: string;
  private readonly token: string;
  private readonly connectTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  private readonly webSocketFactory?: (url: string, headers: Record<string, string>) => CodexWebSocket;
  private readonly statusListeners = new Set<Listener<ConnectionState>>();
  private readonly notificationListeners = new Set<(method: string, params: Record<string, unknown>) => void>();
  private requestHandler: CodexServerRequestHandler | null = null;
  private state: ConnectionState = { status: "idle" };
  private socket: CodexWebSocket | null = null;
  private pending = new Map<number, PendingRequest>();
  private nextId = 1;
  private connectionWait: ConnectionWait | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectEnabled: boolean;
  private reconnectFailures = 0;
  private attempts = 0;
  private disposed = false;
  private serverInfo: { version: string | null } | null = null;
  private codexHome: string | null = null;

  constructor(options: CodexConnectionOptions) {
    this.url = normalizeCodexUrl(options.url);
    this.token = options.token?.trim() ?? "";
    this.connectTimeoutMs = timeout(options.timeoutMs, 20_000);
    this.requestTimeoutMs = timeout(options.requestTimeoutMs, 30_000);
    this.reconnectEnabled = options.reconnectEnabled ?? false;
    this.webSocketFactory = options.webSocketFactory;
  }

  getConnectionState(): ConnectionState {
    return { ...this.state };
  }

  subscribeConnectionStatus(listener: Listener<ConnectionState>): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  onNotification(listener: (method: string, params: Record<string, unknown>) => void): () => void {
    this.notificationListeners.add(listener);
    return () => {
      this.notificationListeners.delete(listener);
    };
  }

  setServerRequestHandler(handler: CodexServerRequestHandler | null): void {
    this.requestHandler = handler;
  }

  getLastServerInfoMessage(): { version: string | null } | null {
    return this.serverInfo ? { ...this.serverInfo } : null;
  }

  /** CODEX_HOME reported by the app-server; its parent is the default browse root. */
  getCodexHome(): string | null {
    return this.codexHome;
  }

  setReconnectEnabled(enabled: boolean): void {
    this.reconnectEnabled = enabled;
    if (!enabled) this.cancelReconnect();
  }

  connect(): Promise<void> {
    if (this.disposed) {
      return Promise.reject(new CodexRpcError("DISPOSED", "The Codex connection was closed."));
    }
    if (this.state.status === "connected") return Promise.resolve();
    if (this.connectionWait) return this.connectionWait.promise;
    this.cancelReconnect();
    const attempt = ++this.attempts;
    this.setState({ status: "connecting", attempt });
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<void>((accept, fail) => {
      resolve = accept;
      reject = fail;
    });
    const timer = setTimeout(() => {
      if (this.connectionWait?.timer === timer) {
        this.loseConnection(new CodexRpcError("TIMEOUT", `Codex did not finish the WebSocket handshake within ${Math.round(this.connectTimeoutMs / 1000)}s. Check the server URL, the network path to the computer, and the token.`));
      }
    }, this.connectTimeoutMs);
    this.connectionWait = { promise, resolve, reject, timer };
    this.openSocket();
    return promise;
  }

  private openSocket(): void {
    let socket: CodexWebSocket;
    try {
      const headers: Record<string, string> = {};
      if (this.token) headers.Authorization = `Bearer ${this.token}`;
      socket = this.createSocket(headers);
    } catch (error) {
      const detail = error instanceof Error ? ` ${cleanSocketDetail(error.message)}` : "";
      this.loseConnection(new CodexRpcError("CONNECTION_ERROR", `Could not open the Codex WebSocket connection.${detail}`));
      return;
    }
    this.socket = socket;
    let sawError = false;
    let errorFallback: ReturnType<typeof setTimeout> | null = null;
    const clearErrorFallback = () => {
      if (errorFallback === null) return;
      clearTimeout(errorFallback);
      errorFallback = null;
    };
    socket.onopen = () => {
      if (this.socket !== socket) return;
      sawError = false;
      clearErrorFallback();
      void this.handshake(socket);
    };
    socket.onmessage = (event) => {
      if (this.socket !== socket) return;
      this.handleMessage(event.data);
    };
    socket.onerror = () => {
      if (this.socket !== socket) return;
      sawError = true;
      // React Native dispatches a close event synchronously after the error
      // event, and its reason carries the native failure (for example the HTTP
      // 401 status or the network error). Give that event a moment to arrive
      // before falling back to a bare error.
      if (errorFallback !== null) return;
      errorFallback = setTimeout(() => {
        errorFallback = null;
        if (this.socket !== socket) return;
        this.loseConnection(describeSocketFailure(this.url, this.token.length > 0, undefined));
      }, 250);
    };
    socket.onclose = (event) => {
      if (this.socket !== socket) return;
      clearErrorFallback();
      if (!sawError && event.code === 1000 && !event.reason) {
        this.loseConnection(new CodexRpcError("CONNECTION_ERROR", `Codex connection closed (${event.code}).`));
        return;
      }
      this.loseConnection(
        describeSocketFailure(this.url, this.token.length > 0, event.reason, event.code),
      );
    };
  }

  private createSocket(headers: Record<string, string>): CodexWebSocket {
    if (this.webSocketFactory) return this.webSocketFactory(this.url, headers);
    if (Platform.OS === "web") {
      return new WebSocket(this.url) as unknown as CodexWebSocket;
    }
    // React Native's iOS WebSocket always adds an Origin header, which codex
    // app-server rejects with HTTP 403. Use URLSessionWebSocketTask when this
    // native build provides it; older builds fall back to the RN WebSocket.
    const nativeSocket = createClackoWebSocket(this.url, headers);
    if (nativeSocket) return nativeSocket;
    const NativeWebSocket = WebSocket as unknown as new (
      url: string,
      protocols?: string | string[],
      options?: { headers?: Record<string, string> },
    ) => CodexWebSocket;
    return new NativeWebSocket(this.url, undefined, Object.keys(headers).length ? { headers } : undefined);
  }

  private async handshake(socket: CodexWebSocket): Promise<void> {
    try {
      const response = await this.sendRequest("initialize", {
        clientInfo: { name: "clacko", title: "Clacko", version: "1.0.0" },
        capabilities: null,
      }, this.connectTimeoutMs);
      if (this.socket !== socket) return;
      const info = asRecord(response);
      const userAgent = asString(info.userAgent) ?? null;
      this.serverInfo = { version: userAgent };
      const codexHome = asString(info.codexHome)?.trim();
      if (codexHome) this.codexHome = codexHome;
      this.sendNotification("initialized", {});
      this.reconnectFailures = 0;
      this.setState({ status: "connected" });
      const wait = this.connectionWait;
      this.connectionWait = null;
      if (wait) {
        clearTimeout(wait.timer);
        wait.resolve();
      }
    } catch (error) {
      if (this.socket !== socket) return;
      this.loseConnection(error instanceof Error ? error : new CodexRpcError("PROTOCOL_ERROR", "Codex app-server handshake failed."));
    }
  }

  private handleMessage(data: unknown): void {
    if (typeof data !== "string") return;
    let message: unknown;
    try {
      message = JSON.parse(data);
    } catch {
      this.loseConnection(new CodexRpcError("PROTOCOL_ERROR", "Codex sent a malformed protocol frame."));
      return;
    }
    if (!isRecord(message)) return;
    const id = message.id;
    const method = asString(message.method);
    if (method && id !== undefined && id !== null && (typeof id === "number" || typeof id === "string")) {
      void this.handleServerRequest(id, method, asRecord(message.params));
      return;
    }
    if (id !== undefined && id !== null && ("result" in message || "error" in message)) {
      if (typeof id !== "number") return;
      const pending = this.pending.get(id);
      if (!pending) return;
      this.pending.delete(id);
      clearTimeout(pending.timer);
      if ("error" in message) {
        const error = asRecord(message.error);
        pending.reject(new CodexRpcError(
          "RPC_ERROR",
          asString(error.message) ?? `Codex ${pending.method} failed.`,
          typeof error.code === "number" || typeof error.code === "string" ? error.code : undefined,
          error.data,
        ));
      } else {
        pending.resolve(message.result);
      }
      return;
    }
    if (method) {
      const params = asRecord(message.params);
      for (const listener of [...this.notificationListeners]) {
        try {
          listener(method, params);
        } catch {
          // Isolate subscriber failures.
        }
      }
    }
  }

  private async handleServerRequest(
    rpcId: number | string,
    method: string,
    params: Record<string, unknown>,
  ): Promise<void> {
    const socket = this.socket;
    try {
      if (!this.requestHandler) {
        throw new CodexRpcError("RPC_ERROR", `Clacko does not handle Codex request ${method}.`, -32601);
      }
      const result = await this.requestHandler(method, params, rpcId);
      if (this.socket === socket && socket?.readyState === 1) {
        socket.send(JSON.stringify({ id: rpcId, result: result ?? {} }));
      }
    } catch (error) {
      if (this.socket !== socket || socket?.readyState !== 1) return;
      const rpcError = error instanceof CodexRpcError ? error : null;
      socket.send(JSON.stringify({
        id: rpcId,
        error: {
          code: typeof rpcError?.rpcCode === "number" ? rpcError.rpcCode : -32603,
          message: error instanceof Error ? error.message : "Clacko could not handle the Codex request.",
        },
      }));
    }
  }

  request<T = unknown>(method: string, params?: Record<string, unknown>, options?: { timeoutMs?: number }): Promise<T> {
    if (this.disposed) {
      return Promise.reject(new CodexRpcError("DISPOSED", "The Codex connection was closed."));
    }
    if (this.state.status !== "connected" || !this.socket || this.socket.readyState !== 1) {
      return Promise.reject(new CodexRpcError("NOT_CONNECTED", "Codex is not connected."));
    }
    let timeoutMs: number;
    try {
      timeoutMs = timeout(options?.timeoutMs, this.requestTimeoutMs);
    } catch (error) {
      return Promise.reject(error);
    }
    return this.sendRequest(method, params, timeoutMs) as Promise<T>;
  }

  notify(method: string, params?: Record<string, unknown>): void {
    if (this.state.status !== "connected") {
      throw new CodexRpcError("NOT_CONNECTED", "Codex is not connected.");
    }
    this.sendNotification(method, params);
  }

  private sendRequest(method: string, params: Record<string, unknown> | undefined, timeoutMs: number): Promise<unknown> {
    const socket = this.socket;
    if (!socket || socket.readyState !== 1) {
      return Promise.reject(new CodexRpcError("CONNECTION_ERROR", "Codex connection was lost before the request could be sent."));
    }
    const id = this.nextId++;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        const pending = this.pending.get(id);
        if (!pending) return;
        this.pending.delete(id);
        pending.reject(new CodexRpcError("TIMEOUT", `Codex ${method} timed out. Its outcome is unknown; refresh before retrying a mutation.`));
      }, timeoutMs);
      this.pending.set(id, { method, resolve, reject, timer });
      try {
        socket.send(JSON.stringify({ id, method, ...(params === undefined ? {} : { params }) }));
      } catch {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(new CodexRpcError("CONNECTION_ERROR", "Codex connection was lost while sending the request."));
      }
    });
  }

  private sendNotification(method: string, params?: Record<string, unknown>): void {
    const socket = this.socket;
    if (!socket || socket.readyState !== 1) {
      throw new CodexRpcError("CONNECTION_ERROR", "Codex connection was lost before the notification could be sent.");
    }
    socket.send(JSON.stringify({ method, ...(params === undefined ? {} : { params }) }));
  }

  private loseConnection(error: Error): void {
    if (this.disposed) return;
    this.retireSocket();
    this.rejectPending(error);
    const wait = this.connectionWait;
    this.connectionWait = null;
    if (wait) {
      clearTimeout(wait.timer);
      wait.reject(error);
    }
    this.setState({ status: "disconnected", reason: error.message });
    if (this.reconnectEnabled) this.scheduleReconnect();
  }

  private retireSocket(): void {
    const socket = this.socket;
    this.socket = null;
    if (!socket) return;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onerror = null;
    socket.onclose = null;
    try {
      socket.close(1000, "client disconnect");
    } catch {
      // Already closed.
    }
  }

  private rejectPending(error: Error): void {
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      clearTimeout(pending.timer);
      pending.reject(error);
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer) return;
    const delayMs = Math.min(10_000, 1000 * 2 ** Math.min(this.reconnectFailures, 3));
    this.reconnectFailures += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.disposed || this.state.status === "connected") return;
      this.connect().catch(() => {
        // connect() schedules the next attempt through loseConnection.
      });
    }, delayMs);
  }

  private cancelReconnect(): void {
    if (!this.reconnectTimer) return;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  private setState(state: ConnectionState): void {
    this.state = state;
    for (const listener of [...this.statusListeners]) {
      try {
        listener({ ...state });
      } catch {
        // Isolate subscriber failures.
      }
    }
  }

  async close(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.reconnectEnabled = false;
    this.cancelReconnect();
    this.retireSocket();
    const error = new CodexRpcError("DISPOSED", "The Codex connection was closed.");
    this.rejectPending(error);
    const wait = this.connectionWait;
    this.connectionWait = null;
    if (wait) {
      clearTimeout(wait.timer);
      wait.reject(error);
    }
    this.setState({ status: "disposed" });
    this.statusListeners.clear();
    this.notificationListeners.clear();
    this.requestHandler = null;
  }
}
