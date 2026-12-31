import type {
  BackendAgent,
  BackendAgentStreamMessage,
  BackendTimelineEntry,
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
  FetchAgentTimelineOptions,
} from "../backend/types.ts";

/** MCP server the orchestration layer injects into agents that support it. */
export interface ProviderMcpServer {
  name: string;
  url: string;
  headers?: Record<string, string>;
}

/** Per-agent context handed to the provider when a session is created. */
export interface ProviderSessionContext {
  /** Conversation id; also the caller id for orchestration tools. */
  agentId: string;
  /** Owner identity role and workspace binding, for providers that inject prompts/tools. */
  kind?: "personal" | "workspace";
  workspaceId?: string;
  mcpServer?: ProviderMcpServer;
}

/** Optional existing session + history adopted into the core without a new provider session. */
export interface AdoptAgentMeta {
  id?: string;
  agentId?: string;
  kind?: "personal" | "workspace";
  parentId?: string | null;
  notifyParentOnFinish?: boolean;
  timeline?: BackendTimelineEntry[];
}

/**
 * Internal provider adapter driven by the orchestration layer. Session ids in
 * this interface are the provider's own ids; AgentManager maps them to
 * daemon-owned agent ids and owns records, state, and timeline.
 */
export interface AgentProvider {
  readonly kind: string;
  connect(): Promise<void>;
  close(): Promise<void>;
  setReconnectEnabled(enabled: boolean): void;
  getConnectionState(): ConnectionState;
  subscribeConnectionStatus(listener: (state: ConnectionState) => void): () => void;
  getServerVersion(): string | null;

  createSession(options: CreateAgentOptions, context?: ProviderSessionContext): Promise<BackendAgent>;
  fetchSession(sessionId: string): Promise<BackendAgent | null>;
  sendMessage(
    sessionId: string,
    text: string,
    options?: { messageId?: string; attachments?: BackendAttachment[] },
  ): Promise<void>;
  cancelSession(sessionId: string): Promise<void>;
  archiveSession(sessionId: string): Promise<void>;
  renameSession?(sessionId: string, title: string): Promise<void>;
  setSessionModel?(sessionId: string, model: string | null): Promise<void>;
  setSessionMode?(sessionId: string, modeId: string): Promise<void>;
  respondToPermission(sessionId: string, requestId: string, response: BackendPermissionResponse): Promise<void>;
  fetchSessionTimeline(sessionId: string, options?: FetchAgentTimelineOptions): Promise<BackendAgentTimeline>;

  fetchWorkspaces(): Promise<BackendWorkspacesResult>;
  getProvidersSnapshot(options?: { cwd?: string }): Promise<BackendProvidersSnapshot>;
  listSessionModes?(options?: { cwd?: string }): Promise<BackendSessionMode[]>;
  listDirectory(cwd: string, path: string): Promise<BackendDirectory>;
  readFile(cwd: string, path: string): Promise<BackendFile>;
  writeTextFile?(cwd: string, path: string, text: string): Promise<void>;
  createDirectory?(cwd: string, path: string): Promise<void>;
  moveEntry?(cwd: string, from: string, to: string): Promise<void>;
  trashEntry?(cwd: string, path: string): Promise<void>;

  /** Events below are keyed by provider session id (the `agentId` field). */
  onSessionStream(listener: (message: BackendAgentStreamMessage) => void): () => void;
  onSessionUpdate(listener: (message: BackendAgentUpdateMessage) => void): () => void;
  onPermissionRequest(listener: (message: BackendPermissionRequestMessage) => void): () => void;
}
