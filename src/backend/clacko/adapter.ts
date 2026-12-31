import type {
  BackendAgent,
  BackendAgentStreamMessage,
  BackendAgentTimeline,
  BackendAgentUpdateMessage,
  BackendAttachment,
  BackendDirectory,
  BackendFile,
  BackendPermissionRequestMessage,
  BackendPermissionResponse,
  BackendProvidersSnapshot,
  BackendSessionMode,
  BackendWorkspacesResult,
  ConnectionState,
  CreateAgentOptions,
  FetchAgentsOptions,
  FetchAgentTimelineOptions,
  WriterBackend,
} from "../types";
import { openDaemonEvents, type SseHandle } from "./sse";

export interface ClackoConnectionOptions {
  url: string;
  token: string;
}

type Listener<T> = (value: T) => void;

function notify<T>(listeners: Set<Listener<T>>, value: T): void {
  for (const listener of [...listeners]) {
    if (!listeners.has(listener)) continue;
    try {
      listener(value);
    } catch {
      // Isolate subscriber failures.
    }
  }
}

function uniqueId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function normalizeClackoUrl(input: string): string {
  const raw = input.trim();
  if (!raw) throw new Error("Enter the Clacko CLI daemon URL.");
  const withScheme = /^[a-z][a-z\d+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error("Enter a valid daemon URL, such as http://localhost:4097.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Clacko CLI daemon URLs must start with http:// or https://.");
  }
  if (!url.hostname) throw new Error("The daemon URL is missing a host.");
  url.username = "";
  url.password = "";
  url.hash = "";
  url.search = "";
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`;
}

/**
 * Client for the Clacko CLI daemon's HTTP + SSE API. The daemon owns agent
 * records, timelines, orchestration and schedules; this adapter only translates
 * the shared WriterBackend contract into daemon requests and events.
 */
export class ClackoBackend implements WriterBackend {
  readonly kind = "clacko";
  private readonly baseUrl: string;
  private readonly token: string;
  private state: ConnectionState = { status: "idle" };
  private readonly statusListeners = new Set<Listener<ConnectionState>>();
  private readonly streamListeners = new Set<Listener<BackendAgentStreamMessage>>();
  private readonly updateListeners = new Set<Listener<BackendAgentUpdateMessage>>();
  private readonly permissionListeners = new Set<Listener<BackendPermissionRequestMessage>>();
  private sse: SseHandle | null = null;
  private reconnectEnabled = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private attempts = 0;
  private disposed = false;
  private serverVersion: string | null = null;

  constructor(options: ClackoConnectionOptions) {
    this.baseUrl = normalizeClackoUrl(options.url);
    this.token = options.token.trim();
  }

  private setState(state: ConnectionState): void {
    this.state = state;
    notify(this.statusListeners, state);
  }

  getConnectionState(): ConnectionState {
    return this.state;
  }

  subscribeConnectionStatus(listener: Listener<ConnectionState>): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  getLastServerInfoMessage(): { version: string | null } | null {
    return { version: this.serverVersion };
  }

  setReconnectEnabled(enabled: boolean): void {
    this.reconnectEnabled = enabled;
    if (!enabled && this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    return {
      Authorization: `Bearer ${this.token}`,
      ...(extra ?? {}),
    };
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    if (this.disposed) throw new Error("Connection was closed.");
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers: this.headers({
          ...(init?.body !== undefined ? { "Content-Type": "application/json" } : {}),
          ...((init?.headers as Record<string, string> | undefined) ?? {}),
        }),
      });
    } catch (error) {
      throw new Error(
        error instanceof Error
          ? `Could not reach the Clacko CLI daemon: ${error.message}`
          : "Could not reach the Clacko CLI daemon.",
      );
    }
    const text = await response.text();
    let body: unknown = null;
    if (text.trim()) {
      try {
        body = JSON.parse(text);
      } catch {
        if (response.ok) throw new Error("The Clacko CLI daemon returned invalid JSON.");
      }
    }
    if (!response.ok) {
      const message = typeof body === "object" && body !== null && "message" in body
        ? String((body as { message?: unknown }).message ?? "")
        : `HTTP ${response.status}`;
      throw new Error(message || `Clacko CLI daemon request failed (HTTP ${response.status}).`);
    }
    return body as T;
  }

  private async requestBytes(path: string): Promise<{ bytes: Uint8Array; response: Response }> {
    if (this.disposed) throw new Error("Connection was closed.");
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, { headers: this.headers() });
    } catch (error) {
      throw new Error(
        error instanceof Error
          ? `Could not reach the Clacko CLI daemon: ${error.message}`
          : "Could not reach the Clacko CLI daemon.",
      );
    }
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      let message = `HTTP ${response.status}`;
      try {
        const parsed = JSON.parse(text) as { message?: unknown };
        if (typeof parsed.message === "string") message = parsed.message;
      } catch {
        // keep HTTP status
      }
      throw new Error(message);
    }
    const buffer = await response.arrayBuffer();
    return { bytes: new Uint8Array(buffer), response };
  }

  async connect(): Promise<void> {
    if (this.disposed) throw new Error("Connection was closed.");
    this.setState({ status: "connecting", attempt: this.attempts });
    try {
      const info = await this.request<Record<string, unknown>>("/api/info");
      this.serverVersion = typeof info.version === "string" ? info.version : null;
      await this.openEvents();
      this.attempts = 0;
      this.setState({ status: "connected" });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not connect to the Clacko CLI daemon.";
      this.closeEvents();
      if (!this.disposed) {
        this.setState({ status: "disconnected", reason: message });
        this.scheduleReconnect();
      }
      throw error instanceof Error ? error : new Error(message);
    }
  }

  private openEvents(): Promise<void> {
    this.closeEvents();
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.closeEvents();
        reject(new Error("The Clacko CLI daemon accepted the connection but its event stream did not start."));
      }, 20_000);
      this.sse = openDaemonEvents(`${this.baseUrl}/api/events`, this.headers(), {
        onOpen: () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve();
        },
        onEvent: (data) => this.handleEvent(data),
        onError: (message) => {
          this.sse = null;
          if (this.disposed) return;
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(new Error(message));
            return;
          }
          this.setState({ status: "disconnected", reason: message });
          this.scheduleReconnect();
        },
      });
    });
  }

  private handleEvent(data: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      return;
    }
    if (typeof parsed !== "object" || parsed === null) return;
    const envelope = parsed as { type?: unknown; payload?: unknown };
    if (typeof envelope.type !== "string") return;
    switch (envelope.type) {
      case "agent_stream":
        notify(this.streamListeners, envelope.payload as BackendAgentStreamMessage);
        return;
      case "agent_update":
        notify(this.updateListeners, envelope.payload as BackendAgentUpdateMessage);
        return;
      case "permission_request":
        notify(this.permissionListeners, envelope.payload as BackendPermissionRequestMessage);
        return;
      default:
        return;
    }
  }

  private closeEvents(): void {
    this.sse?.close();
    this.sse = null;
  }

  private scheduleReconnect(): void {
    if (!this.reconnectEnabled || this.disposed || this.reconnectTimer) return;
    this.attempts += 1;
    const delay = Math.min(5_000, 500 * this.attempts);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect().catch(() => {});
    }, delay);
  }

  onAppForeground(): void {
    if (this.disposed) return;
    if (this.state.status === "connected") {
      if (!this.sse) void this.connect().catch(() => {});
      return;
    }
    if (this.state.status === "disconnected") {
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      void this.connect().catch(() => {});
    }
  }

  async close(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.closeEvents();
    this.setState({ status: "disposed" });
    this.streamListeners.clear();
    this.updateListeners.clear();
    this.permissionListeners.clear();
    this.statusListeners.clear();
  }

  fetchWorkspaces(): Promise<BackendWorkspacesResult> {
    return this.request("/api/workspaces");
  }

  fetchAgents(options?: FetchAgentsOptions): Promise<{
    entries: Array<{ agent: BackendAgent }>;
    pageInfo: { hasMore: boolean; nextCursor: string | null };
  }> {
    const params: string[] = [];
    if (options?.filter?.includeArchived) params.push("includeArchived=1");
    if (options?.page?.limit) params.push(`limit=${options.page.limit}`);
    if (options?.page?.cursor) params.push(`cursor=${encodeURIComponent(options.page.cursor)}`);
    if (options?.scope) params.push(`scope=${encodeURIComponent(options.scope)}`);
    const query = params.length ? `?${params.join("&")}` : "";
    return this.request(`/api/agents${query}`);
  }

  fetchAgent(agentId: string): Promise<{ agent: BackendAgent } | null> {
    return this.request(`/api/agents/${encodeURIComponent(agentId)}`);
  }

  setActiveAgent(_agentId: string | null): void {
    // Agent records and file projections are daemon-owned; nothing to bind here.
  }

  createAgent(options: CreateAgentOptions): Promise<BackendAgent> {
    return this.request("/api/agents", {
      method: "POST",
      body: JSON.stringify(options),
    });
  }

  archiveAgent(agentId: string): Promise<void> {
    return this.request(`/api/agents/${encodeURIComponent(agentId)}/archive`, { method: "POST" });
  }

  renameAgent(agentId: string, title: string): Promise<void> {
    return this.request(`/api/agents/${encodeURIComponent(agentId)}/rename`, {
      method: "POST",
      body: JSON.stringify({ title }),
    });
  }

  cancelAgent(agentId: string): Promise<void> {
    return this.request(`/api/agents/${encodeURIComponent(agentId)}/cancel`, { method: "POST" });
  }

  setAgentModel(agentId: string, model: string | null): Promise<void> {
    return this.request(`/api/agents/${encodeURIComponent(agentId)}/model`, {
      method: "POST",
      body: JSON.stringify({ model }),
    });
  }

  createMessageId(): string {
    return `msg_clacko_${uniqueId().replace(/-/g, "")}`;
  }

  sendAgentMessage(
    agentId: string,
    text: string,
    options?: { messageId?: string; attachments?: BackendAttachment[] },
  ): Promise<void> {
    return this.request(`/api/agents/${encodeURIComponent(agentId)}/messages`, {
      method: "POST",
      body: JSON.stringify({
        text,
        ...(options?.messageId ? { messageId: options.messageId } : {}),
        ...(options?.attachments?.length ? { attachments: options.attachments } : {}),
      }),
    });
  }

  fetchAgentTimeline(agentId: string, options?: FetchAgentTimelineOptions): Promise<BackendAgentTimeline> {
    const params: string[] = [];
    if (options?.limit) params.push(`limit=${options.limit}`);
    if (options?.beforeSeq !== undefined) params.push(`beforeSeq=${options.beforeSeq}`);
    if (options?.direction) params.push(`direction=${encodeURIComponent(options.direction)}`);
    if (options?.projection) params.push(`projection=${encodeURIComponent(options.projection)}`);
    const query = params.length ? `?${params.join("&")}` : "";
    return this.request(`/api/agents/${encodeURIComponent(agentId)}/timeline${query}`);
  }

  listDirectory(cwd: string, path: string): Promise<BackendDirectory> {
    const params = `cwd=${encodeURIComponent(cwd)}&path=${encodeURIComponent(path)}`;
    return this.request(`/api/fs/list?${params}`);
  }

  async readFile(cwd: string, path: string): Promise<BackendFile> {
    const params = `cwd=${encodeURIComponent(cwd)}&path=${encodeURIComponent(path)}`;
    const { bytes, response } = await this.requestBytes(`/api/fs/read?${params}`);
    const headerPath = response.headers.get("x-clacko-path");
    const mime = response.headers.get("content-type")?.split(";")[0]?.trim() || "application/octet-stream";
    const kindHeader = response.headers.get("x-clacko-kind");
    const kind: BackendFile["kind"] = kindHeader === "text" || kindHeader === "image" || kindHeader === "binary"
      ? kindHeader
      : mime.startsWith("image/") ? "image" : mime.startsWith("text/") ? "text" : "binary";
    const sizeHeader = Number(response.headers.get("x-clacko-size"));
    return {
      bytes,
      mime,
      size: Number.isFinite(sizeHeader) && sizeHeader > 0 ? sizeHeader : bytes.length,
      path: headerPath ? decodeURIComponent(headerPath) : path,
      kind,
      modifiedAt: response.headers.get("x-clacko-modified-at") ?? new Date().toISOString(),
    };
  }

  listSessionModes(options?: { cwd?: string }): Promise<BackendSessionMode[]> {
    const query = options?.cwd ? `?cwd=${encodeURIComponent(options.cwd)}` : "";
    return this.request(`/api/modes${query}`);
  }

  setSessionMode(agentId: string, modeId: string): Promise<void> {
    return this.request(`/api/agents/${encodeURIComponent(agentId)}/mode`, {
      method: "POST",
      body: JSON.stringify({ modeId }),
    });
  }

  writeTextFile(cwd: string, path: string, text: string): Promise<void> {
    return this.request("/api/fs/write", {
      method: "POST",
      body: JSON.stringify({ cwd, path, text }),
    });
  }

  createDirectory(cwd: string, path: string): Promise<void> {
    return this.request("/api/fs/mkdir", {
      method: "POST",
      body: JSON.stringify({ cwd, path }),
    });
  }

  moveEntry(cwd: string, from: string, to: string): Promise<void> {
    return this.request("/api/fs/move", {
      method: "POST",
      body: JSON.stringify({ cwd, from, to }),
    });
  }

  trashEntry(cwd: string, path: string): Promise<void> {
    return this.request("/api/fs/trash", {
      method: "POST",
      body: JSON.stringify({ cwd, path }),
    });
  }

  getProvidersSnapshot(options?: { cwd?: string }): Promise<BackendProvidersSnapshot> {
    const query = options?.cwd ? `?cwd=${encodeURIComponent(options.cwd)}` : "";
    return this.request(`/api/providers${query}`);
  }

  respondToPermission(
    agentId: string,
    requestId: string,
    response: BackendPermissionResponse,
  ): Promise<void> {
    return this.request(
      `/api/agents/${encodeURIComponent(agentId)}/permissions/${encodeURIComponent(requestId)}/reply`,
      {
        method: "POST",
        body: JSON.stringify({
          behavior: response.behavior,
          ...(response.selectedActionId ? { selectedActionId: response.selectedActionId } : {}),
          ...(response.answer ? { answer: response.answer } : {}),
        }),
      },
    );
  }

  onAgentStream(listener: Listener<BackendAgentStreamMessage>): () => void {
    this.streamListeners.add(listener);
    return () => {
      this.streamListeners.delete(listener);
    };
  }

  onAgentUpdate(listener: Listener<BackendAgentUpdateMessage>): () => void {
    this.updateListeners.add(listener);
    return () => {
      this.updateListeners.delete(listener);
    };
  }

  onPermissionRequest(listener: Listener<BackendPermissionRequestMessage>): () => void {
    this.permissionListeners.add(listener);
    return () => {
      this.permissionListeners.delete(listener);
    };
  }
}
