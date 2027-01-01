/** The writer's backend contract. Transport and provider SDK types stay private. */
export type BackendKind = "paseo" | (string & {});

export type ConnectionState =
  | { status: "idle" }
  | { status: "connecting"; attempt: number }
  | { status: "connected" }
  | { status: "disconnected"; reason?: string }
  | { status: "disposed" };

export type BackendAgentStatus = "initializing" | "idle" | "running" | "error" | "closed";

/**
 * Session usage a backend knows how to report. Every field is optional because
 * providers expose different pieces: OpenCode prices a whole session, while a
 * provider that only tracks a context window fills the two context fields.
 */
export interface BackendUsage {
  /** Prompt tokens counted over the session. */
  inputTokens?: number;
  /** Completion tokens counted over the session. */
  outputTokens?: number;
  /** Prompt tokens the provider served from its cache. */
  cachedTokens?: number;
  reasoningTokens?: number;
  /** Total session cost in USD, when the backend prices the session. */
  costUsd?: number;
  /** Tokens currently occupying the model's context window. */
  contextUsedTokens?: number;
  contextMaxTokens?: number;
}

export interface BackendDelegationInfo {
  /** Conversation that delegated or spawned this one. */
  callerId: string;
  callerAgentId?: string;
  /** Entry that triggered it, e.g. "app", "agent", "schedule". */
  channel: string;
  action: string;
  policy: {
    decision: "allow" | "ask" | "deny";
    rule: string;
    note?: string;
    approvedBy?: "policy" | "user";
    decidedAt: string;
  };
  startedAt: string;
  finishedAt?: string;
}

export interface BackendAgent {
  /** An opaque writing-conversation ID, distinct from a configured runtime/profile ID. */
  id: string;
  provider: string;
  /** Working mode chosen for this conversation, when the backend has modes. */
  modeId?: string;
  cwd: string;
  workspaceId?: string;
  /** Long-lived owner identity and its kind; local conversations carry both. */
  agentId?: string;
  kind?: "personal" | "workspace";
  model: string | null;
  status: BackendAgentStatus;
  title: string | null;
  /** Parent conversation when this one was delegated or spawned by another. */
  parentId?: string | null;
  /** Trigger source, policy verdict and lifetime for delegated conversations. */
  delegation?: BackendDelegationInfo;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string | null;
  /** Snapshot of the session's usage, when the backend reports any. */
  usage?: BackendUsage;
}

export interface BackendAgentEntry {
  agent: BackendAgent;
}

/** A named persona (bot) on backends that support multiple bots. */
export interface BackendBot {
  id: string;
  name: string;
  avatar?: string;
  createdAt?: string;
}

export interface BackendWorkspaceEntry {
  id: string;
  title: string | null;
  name: string;
  workspaceDirectory: string;
  rootPath: string;
  customName?: string | null;
  displayName: string;
  /** Backends that group workspaces under a project expose its id. */
  projectId?: string;
}

export interface BackendPageInfo {
  hasMore: boolean;
  nextCursor: string | null;
}

export interface FetchAgentsOptions {
  scope?: "active";
  filter?: { includeArchived?: boolean };
  sort?: Array<{ key: "updated_at"; direction: "asc" | "desc" }>;
  page?: { limit: number; cursor?: string };
}

export interface BackendAgentsResult {
  entries: BackendAgentEntry[];
  pageInfo: BackendPageInfo;
}

export interface BackendWorkspacesResult {
  entries: BackendWorkspaceEntry[];
  pageInfo: BackendPageInfo;
}

export interface CreateAgentOptions {
  provider: string;
  cwd: string;
  model?: string;
  workspaceId?: string;
  /** Owner bot for conversations created on an orchestrated local host. */
  kind?: "personal" | "workspace";
  agentId?: string;
  /**
   * Session-level instructions: the writing prompt, a persona, a carried-over
   * summary. Backends that own a system prompt apply it when the conversation
   * is created; backends without one ignore it, because posting instructions as
   * a user message puts words in the reader's mouth.
   */
  systemPrompt?: string;
  /** Working mode for the new conversation, when the backend has modes. */
  mode?: string;
}

/**
 * A backend-defined working mode (OpenCode calls these agents): how the
 * conversation behaves, independent of which model serves it.
 */
export interface BackendSessionMode {
  id: string;
  name: string;
  description?: string;
  /** True when the mode refuses file edits (e.g. OpenCode's Plan). */
  readOnly?: boolean;
}

export interface BackendPermissionAction {
  id: string;
  label?: string;
  behavior: "allow" | "deny";
}

export interface BackendPermissionQuestion {
  /** Stable answer key; defaults to the header or question index. */
  key?: string;
  header?: string;
  question: string;
  options?: Array<{ label: string; description?: string }>;
  multiSelect?: boolean;
  allowOther?: boolean;
  placeholder?: string;
  allowEmpty?: boolean;
}

export interface BackendPermissionRequest {
  id: string;
  /** "question" is the agent asking for a decision, not for tool approval. */
  kind?: "tool" | "plan" | "question" | "mode" | "other";
  name?: string;
  title?: string;
  description?: string;
  /** "policy" asks the reader to confirm an orchestration action; never auto-approve it. */
  source?: "policy";
  /** Set when the reader has to type an answer rather than pick one. */
  input?: { kind: "text" | "number" };
  /** Structured multi-question forms (Paseo); answers go back keyed by header/key. */
  questions?: BackendPermissionQuestion[];
  actions?: BackendPermissionAction[];
}

export interface BackendPermissionResponse {
  behavior: "allow" | "deny";
  selectedActionId?: string;
  /** Typed answer for a request that asked for input. */
  answer?: string;
  /** Answers for a structured question request, keyed by question key/header. */
  answers?: Record<string, string | string[]>;
}

export type BackendTimelineItem =
  | {
      type: "user_message";
      text: string;
      messageId?: string;
      images?: string[];
      /** The reader's answer to an agent question, not a typed prompt. */
      questionAnswer?: boolean;
    }
  // Live text is incremental; a history entry contains the text for that entry.
  | { type: "assistant_message"; text: string; messageId?: string; replace?: boolean }
  | { type: "reasoning"; text: string }
  | {
      type: "tool_call";
      callId?: string;
      name: string;
      status: "running" | "completed" | "failed" | "canceled";
      /** Optional detail shown in activity UI (e.g. shell command, file path, args). */
      detail?: string;
      input?: unknown;
    }
  | {
      type: "error";
      message: string;
      /** A turn cut off by the system or the connection, not by the agent. */
      interrupted?: boolean;
      /** The user message to resend when the reader accepts a retry. */
      retryText?: string;
    }
  | { type: "other" };

export type BackendStreamEvent =
  | { type: "timeline"; item: BackendTimelineItem }
  | { type: "timeline_invalidated" }
  | { type: "permission_requested"; request: BackendPermissionRequest }
  | { type: "turn_completed"; usage?: BackendUsage }
  | { type: "thread_started" | "turn_started" | "turn_failed" | "turn_canceled" | "permission_resolved" | "attention_required" }
  // A partial usage update; merge it into whatever the agent snapshot already has.
  | { type: "usage"; usage: BackendUsage }
  | { type: "other" };

export interface BackendAgentStreamMessage {
  agentId: string;
  event: BackendStreamEvent;
  /** When present, uses the same sequence domain and epoch as fetchAgentTimeline. */
  seq?: number;
  epoch?: string;
}

export interface BackendAgentUpdateMessage {
  agentId: string;
  agent: BackendAgent;
}

export interface BackendPermissionRequestMessage {
  agentId: string;
  request: BackendPermissionRequest;
}

export interface FetchAgentTimelineOptions {
  direction?: "tail";
  projection?: "projected";
  limit?: number;
  /** Return entries whose seqEnd is strictly before this sequence number. */
  beforeSeq?: number;
}

export interface BackendTimelineEntry {
  item: BackendTimelineItem;
  timestamp: string;
  seqStart: number;
  seqEnd: number;
  sourceSeqRanges: Array<{ startSeq: number; endSeq: number }>;
}

export interface BackendAgentTimeline {
  agentId: string;
  agent: BackendAgent | null;
  epoch: string;
  /** The snapshot includes events through maxSeq; newer live events are replayed after it. */
  window: { minSeq: number; maxSeq: number; nextSeq: number };
  entries: BackendTimelineEntry[];
}

export interface BackendDirectoryEntry {
  name: string;
  path: string;
  kind: "file" | "directory";
  size: number;
  modifiedAt?: string;
}

export interface BackendDirectory {
  path: string;
  /** Complete listing of this directory; adapters resolve transport pagination internally. */
  entries: BackendDirectoryEntry[];
}

export interface BackendGitChange {
  /** Two-character porcelain status, trimmed (e.g. "M", "??", "A"). */
  status: string;
  path: string;
}

export interface BackendGitCommit {
  hash: string;
  subject: string;
}

export interface BackendGitInfo {
  branch: string;
  changes: BackendGitChange[];
  commits: BackendGitCommit[];
}

export interface BackendFile {
  bytes: Uint8Array;
  mime: string;
  size: number;
  path: string;
  kind: "text" | "image" | "binary";
  modifiedAt: string;
}

/** An image or file the user attaches to a single prompt. */
export interface BackendAttachment {
  name: string;
  mime: string;
  /** Base64 payload without the `data:` prefix. */
  base64: string;
}

export type ProviderStatus = "ready" | "loading" | "error" | "unavailable";

export interface AgentModelDefinition {
  id: string;
  label: string;
  provider: string;
  description?: string;
  isDefault?: boolean;
  /** Native wire protocol declared by the provider's model catalog. */
  protocol?: "chat-completions" | "responses" | "messages";
  /** Base URL the catalog declares for that protocol. */
  apiBaseUrl?: string;
  /** Whether the protocol can run the provider's hosted web search. */
  supportsSearch?: boolean;
  /** Maximum output tokens advertised by the provider's model catalog. */
  maxOutputTokens?: number;
  /** Thinking controls the model advertises. */
  reasoning?: {
    supported: boolean;
    toggle?: boolean;
    efforts?: string[];
  };
}

export interface BackendProviderEntry {
  provider: string;
  label?: string;
  status: ProviderStatus;
  enabled: boolean;
  error?: string;
  models: AgentModelDefinition[];
  defaultModeId?: string | null;
}

export interface BackendProvidersSnapshot {
  entries: BackendProviderEntry[];
}

export interface WriterBackend {
  readonly kind: BackendKind;
  connect(): Promise<void>;
  close(): Promise<void>;
  setReconnectEnabled(enabled: boolean): void;
  /** Optional: the app returned to the foreground; verify or resume the connection. */
  onAppForeground?(): void;
  getConnectionState(): ConnectionState;
  subscribeConnectionStatus(listener: (state: ConnectionState) => void): () => void;
  getLastServerInfoMessage(): { version: string | null } | null;
  fetchWorkspaces(): Promise<BackendWorkspacesResult>;
  fetchAgents(options?: FetchAgentsOptions): Promise<BackendAgentsResult>;
  fetchAgent(agentId: string): Promise<{ agent: BackendAgent } | null>;
  /** Bind session-owned file projections when several conversations share a directory. */
  setActiveAgent?(agentId: string | null): void;
  createAgent(options: CreateAgentOptions): Promise<BackendAgent>;
  archiveAgent(agentId: string): Promise<void>;
  /** Optional: rename a conversation. Backends without a title API omit it. */
  renameAgent?(agentId: string, title: string): Promise<void>;
  cancelAgent(agentId: string): Promise<void>;
  setAgentModel(agentId: string, model: string | null): Promise<void>;
  /**
   * Change who serves the next turns without replacing the agent. Backends that
   * own their sessions (Local) implement this; others keep the provider bound to
   * the session and switch via a new agent.
   */
  setAgentRouting?(agentId: string, routing: {
    provider?: string;
    model?: string | null;
  }): Promise<void>;
  /**
   * Optional: an id the backend will also store for the message. When present,
   * the optimistic row, the live echo and history all share one key, so a
   * queued or retried send can be recognised instead of duplicated.
   */
  createMessageId?(): string;
  sendAgentMessage(
    agentId: string,
    text: string,
    options?: { messageId?: string; attachments?: BackendAttachment[] },
  ): Promise<void>;
  /**
   * Optional: re-run the newest user turn without appending another copy of the
   * prompt. Used by the "interrupted, retry" notice on backends that own the
   * model history (the local harness); other backends keep their own retry.
   * `text` is the prompt the notice refers to, so a missing saved prompt is
   * appended instead of rerunning an older turn.
   */
  retryAgentTurn?(agentId: string, text?: string): Promise<void>;
  fetchAgentTimeline(agentId: string, options?: FetchAgentTimelineOptions): Promise<BackendAgentTimeline>;
  listDirectory(cwd: string, path: string): Promise<BackendDirectory>;
  readFile(cwd: string, path: string): Promise<BackendFile>;
  /** Optional: read-only Git summary for workspaces that are Git repositories. */
  getGitInfo?(cwd: string): Promise<BackendGitInfo | null>;
  /** Optional: working modes this backend can put a conversation in. */
  listSessionModes?(options?: { cwd?: string }): Promise<BackendSessionMode[]>;
  /** Optional: switch the mode used by subsequent turns of a conversation. */
  setSessionMode?(agentId: string, modeId: string): Promise<void>;
  /**
   * Optional: replace a text file's contents. Backends without it stay
   * read-only, and the editor hides its source save affordance.
   */
  writeTextFile?(cwd: string, path: string, text: string): Promise<void>;
  /**
   * Optional: create a file from raw bytes. Used by workspace file import;
   * backends without it hide the import action.
   */
  writeBinaryFile?(cwd: string, path: string, bytes: Uint8Array): Promise<void>;
  /**
   * Optional: starting folder for the workspace picker on a fresh connection
   * that has no workspace or session yet. Backends that can browse the host
   * filesystem from a known directory provide this.
   */
  fetchDefaultDirectory?(): Promise<string | null>;
  /** Optional local-only file management. */
  createDirectory?(cwd: string, path: string): Promise<void>;
  moveEntry?(cwd: string, from: string, to: string): Promise<void>;
  trashEntry?(cwd: string, path: string): Promise<void>;
  getProvidersSnapshot(options?: { cwd?: string }): Promise<BackendProvidersSnapshot>;
  respondToPermission(agentId: string, requestId: string, response: BackendPermissionResponse): Promise<void>;
  /** Subscriptions survive transport reconnects until the returned disposer is called. */
  onAgentStream(listener: (message: BackendAgentStreamMessage) => void): () => void;
  onAgentUpdate(listener: (message: BackendAgentUpdateMessage) => void): () => void;
  onPermissionRequest(listener: (message: BackendPermissionRequestMessage) => void): () => void;
  /** Optional multi-bot persona API (Local). */
  listBots?(): Promise<BackendBot[]>;
  createBot?(name: string, avatar?: string): Promise<BackendBot>;
  renameBot?(id: string, name: string): Promise<BackendBot>;
  /** Edit a bot's name and avatar in one step. */
  updateBot?(id: string, patch: { name?: string; avatar?: string }): Promise<BackendBot>;
  /** Hide a bot, archive its conversation and move its files aside. */
  archiveBot?(id: string): Promise<void>;
  /** Optional: seed an assistant message into a conversation without a model turn. */
  appendAssistantMessage?(agentId: string, text: string): Promise<void>;
}
