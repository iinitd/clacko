import type {
  AgentModelDefinition,
  BackendAgent,
  BackendAgentsResult,
  BackendAgentStreamMessage,
  BackendAgentTimeline,
  BackendAgentUpdateMessage,
  BackendAttachment,
  BackendDirectory,
  BackendFile,
  BackendPermissionAction,
  BackendPermissionRequest,
  BackendPermissionRequestMessage,
  BackendPermissionResponse,
  BackendProvidersSnapshot,
  BackendStreamEvent,
  BackendTimelineEntry,
  BackendTimelineItem,
  BackendUsage,
  BackendWorkspacesResult,
  ConnectionState,
  CreateAgentOptions,
  FetchAgentsOptions,
  FetchAgentTimelineOptions,
  WriterBackend,
} from "../types";
import { DshFiles } from "./files";
import { DshTransport, type DshConnectionOptions } from "./transport";
import { asNumber, asRecord, asString, DshRpcError, uniqueDshId } from "./wire";

const PROVIDER = "dsh";

type Listener<T> = (value: T) => void;

function subscribe<T>(set: Set<Listener<T>>, listener: Listener<T>): () => void {
  set.add(listener);
  return () => {
    set.delete(listener);
  };
}

function notify<T>(set: Set<Listener<T>>, value: T): void {
  for (const listener of [...set]) {
    if (!set.has(listener)) continue;
    try {
      listener(value);
    } catch {
      // Isolate subscriber failures.
    }
  }
}

function basename(directory: string): string {
  const trimmed = directory.replace(/\/+$/, "");
  const index = trimmed.lastIndexOf("/");
  return (index >= 0 ? trimmed.slice(index + 1) : trimmed) || trimmed || "/";
}

function chunkText(content: unknown): string | null {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts = content.map(chunkText).filter((part): part is string => Boolean(part));
    return parts.length ? parts.join("") : null;
  }
  const record = asRecord(content);
  return typeof record.text === "string" ? record.text : null;
}

function toolDetail(rawInput: unknown, fallback: string): string {
  const input = asRecord(rawInput);
  const direct = asString(input.command) ?? asString(input.cmd) ?? asString(input.file_path) ?? asString(input.path) ?? asString(input.url);
  if (direct) return direct.length > 300 ? `${direct.slice(0, 297)}...` : direct;
  if (rawInput !== undefined && rawInput !== null) {
    try {
      const text = JSON.stringify(rawInput);
      if (text && text !== "{}") return text.length > 300 ? `${text.slice(0, 297)}...` : text;
    } catch {
      // Fall through to the name.
    }
  }
  return fallback;
}

interface DshModelChoice {
  id: string;
  label: string;
  group: string;
  groupLabel: string;
  opaque: string;
  description?: string;
}

interface PendingPermission {
  rpcId: number | string;
  sessionId: string;
  options: Array<{ optionId?: string; name?: string; kind?: string }>;
  resolve(result: unknown): void;
}

interface DshSessionState {
  agent: BackendAgent;
  active: boolean;
  history: BackendTimelineEntry[];
  seq: number;
  epoch: string;
  tools: Map<string, { name: string; status: "running" | "completed" | "failed" | "canceled" }>;
}

function mapToolStatus(status: string | undefined, fallback: "running" | "completed" | "failed" | "canceled"): "running" | "completed" | "failed" | "canceled" {
  switch (status) {
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
    case "canceled":
      return "canceled";
    case "pending":
    case "in_progress":
    case "running":
      return "running";
    default:
      return fallback;
  }
}

/** DeepSeek Harness backend speaking ACP over the dsh-daemon WebSocket. */
export class DshBackend implements WriterBackend {
  readonly kind = "dsh" as const;
  private readonly transport: DshTransport;
  private readonly files: DshFiles;
  private readonly sessions = new Map<string, DshSessionState>();
  private readonly pendingPermissions = new Map<string, PendingPermission>();
  private readonly streamListeners = new Set<Listener<BackendAgentStreamMessage>>();
  private readonly updateListeners = new Set<Listener<BackendAgentUpdateMessage>>();
  private readonly permissionListeners = new Set<Listener<BackendPermissionRequestMessage>>();
  private catalog: DshModelChoice[] = [];
  private defaultModelId: string | null = null;
  private permissionCounter = 0;
  private closed = false;
  private hadConnected = false;

  constructor(options: DshConnectionOptions) {
    this.transport = new DshTransport(options);
    this.files = new DshFiles(this.transport);
    this.transport.onNotification((method, params) => this.handleNotification(method, params));
    this.transport.setServerRequestHandler((method, params, rpcId) => this.handleServerRequest(method, params, rpcId));
    this.transport.subscribeConnectionStatus((state) => {
      if (state.status === "connected") {
        if (this.hadConnected && !this.closed) {
          for (const state of this.sessions.values()) state.active = false;
        }
        this.hadConnected = true;
        return;
      }
      if (state.status === "disconnected" || state.status === "disposed") {
        this.resetConnectionState();
      }
    });
  }

  private resetConnectionState(): void {
    for (const state of this.sessions.values()) state.active = false;
    for (const [requestId, pending] of [...this.pendingPermissions.entries()]) {
      this.pendingPermissions.delete(requestId);
      pending.resolve({ outcome: { outcome: "cancelled" } });
      const state = this.sessions.get(pending.sessionId);
      if (state) this.emit(state, { type: "permission_resolved" });
    }
  }

  async connect(): Promise<void> {
    await this.transport.connect();
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.resetConnectionState();
    this.streamListeners.clear();
    this.updateListeners.clear();
    this.permissionListeners.clear();
    await this.transport.close();
  }

  setReconnectEnabled(enabled: boolean): void {
    this.transport.setReconnectEnabled(enabled);
  }

  onAppForeground(): void {
    if (this.transport.getConnectionState().status === "disconnected") {
      void this.transport.connect().catch(() => {});
    }
  }

  getConnectionState(): ConnectionState {
    return this.transport.getConnectionState();
  }

  subscribeConnectionStatus(listener: Listener<ConnectionState>): () => void {
    return this.transport.subscribeConnectionStatus(listener);
  }

  getLastServerInfoMessage(): { version: string | null } | null {
    return this.transport.getLastServerInfoMessage();
  }

  private emit(state: DshSessionState, event: BackendStreamEvent): void {
    const seq = ++state.seq;
    notify(this.streamListeners, {
      agentId: state.agent.id,
      event,
      epoch: state.epoch,
      seq,
    });
  }

  private emitTimeline(state: DshSessionState, item: BackendTimelineItem): void {
    const nextSeq = state.seq + 1;
    const timestamp = new Date().toISOString();
    state.history.push({
      item,
      timestamp,
      seqStart: nextSeq,
      seqEnd: nextSeq,
      sourceSeqRanges: [{ startSeq: nextSeq, endSeq: nextSeq }],
    });
    if (state.history.length > 4000) {
      state.history.splice(0, state.history.length - 4000);
    }
    this.emit(state, { type: "timeline", item });
  }

  private publishAgent(agentId: string): void {
    const state = this.sessions.get(agentId);
    if (!state) return;
    notify(this.updateListeners, { agentId, agent: state.agent });
  }

  private applyConfigOptions(configOptions: unknown): string | null {
    if (!Array.isArray(configOptions)) return this.defaultModelId;
    const options = configOptions.map(asRecord);
    const modelOption = options.find((entry) => asString(entry.id) === "model" || asString(entry.category) === "model");
    if (!modelOption) return this.defaultModelId;
    const currentValue = asString(modelOption.currentValue) ?? "";
    const rawGroups = Array.isArray(modelOption.options) ? modelOption.options.map(asRecord) : [];
    const choices: DshModelChoice[] = [];
    for (const group of rawGroups) {
      const groupId = asString(group.group) ?? asString(group.name) ?? PROVIDER;
      const groupLabel = asString(group.name) ?? groupId;
      const entries = Array.isArray(group.options) ? group.options.map(asRecord) : [];
      for (const entry of entries) {
        const opaque = asString(entry.value);
        if (!opaque) continue;
        let modelId = asString(entry.name) ?? opaque;
        let providerId = groupId;
        try {
          const parsed = JSON.parse(opaque) as unknown;
          if (Array.isArray(parsed) && typeof parsed[0] === "string" && typeof parsed[1] === "string") {
            providerId = parsed[0];
            modelId = parsed[1];
          }
        } catch {
          // Opaque values that are not route pairs stay as they arrived.
        }
        const description = asString(entry.description);
        choices.push({
          id: modelId,
          label: asString(entry.name) ?? modelId,
          group: providerId,
          groupLabel,
          opaque,
          ...(description ? { description } : {}),
        });
      }
    }
    const idCounts = new Map<string, number>();
    for (const choice of choices) idCounts.set(choice.id, (idCounts.get(choice.id) ?? 0) + 1);
    const unique: DshModelChoice[] = [];
    const seen = new Set<string>();
    for (const choice of choices) {
      const id = (idCounts.get(choice.id) ?? 0) > 1 ? `${choice.group}/${choice.id}` : choice.id;
      if (seen.has(id)) continue;
      seen.add(id);
      unique.push({ ...choice, id });
    }
    if (unique.length > 0) this.catalog = unique;
    const current = this.catalog.find((choice) => choice.opaque === currentValue);
    if (current && this.defaultModelId === null) this.defaultModelId = current.id;
    return current?.id ?? this.defaultModelId;
  }

  private findModel(modelId: string): DshModelChoice | undefined {
    const exact = this.catalog.find((choice) => choice.id === modelId);
    if (exact) return exact;
    return this.catalog.find((choice) => choice.opaque === modelId) ?? this.catalog.find((choice) => choice.label === modelId);
  }

  private async ensureCatalog(cwd?: string): Promise<void> {
    if (this.catalog.length > 0) return;
    const directory = cwd && cwd.startsWith("/") ? cwd : "/";
    const response = asRecord(await this.transport.request("session/new", { cwd: directory, mcpServers: [] }));
    this.applyConfigOptions(response.configOptions);
    const tempId = asString(response.sessionId);
    if (tempId) {
      void this.transport.request("session/close", { sessionId: tempId }).catch(() => {});
    }
  }

  private async requireState(agentId: string): Promise<DshSessionState> {
    const existing = this.sessions.get(agentId);
    if (existing) return existing;
    await this.fetchAgents({ filter: { includeArchived: true } }).catch(() => {});
    const found = this.sessions.get(agentId);
    if (!found) throw new DshRpcError("RPC_ERROR", `DeepSeek Harness session ${agentId} was not found.`);
    return found;
  }

  private async ensureActive(state: DshSessionState): Promise<void> {
    if (state.active) return;
    const response = asRecord(await this.transport.request("session/resume", {
      sessionId: state.agent.id,
      cwd: state.agent.cwd,
      mcpServers: [],
    }));
    const modelId = this.applyConfigOptions(response.configOptions);
    if (modelId && !state.agent.model) state.agent = { ...state.agent, model: modelId };
    state.active = true;
  }

  async fetchWorkspaces(): Promise<BackendWorkspacesResult> {
    await this.fetchAgents({}).catch(() => {});
    const seen = new Set<string>();
    const entries: BackendWorkspacesResult["entries"] = [];
    for (const state of this.sessions.values()) {
      const directory = state.agent.cwd;
      if (!directory || seen.has(directory) || state.agent.archivedAt) continue;
      seen.add(directory);
      const name = basename(directory);
      entries.push({
        id: `${PROVIDER}:${directory}`,
        title: name,
        name,
        workspaceDirectory: directory,
        rootPath: directory,
        displayName: name,
      });
    }
    return { entries, pageInfo: { hasMore: false, nextCursor: null } };
  }

  async fetchAgents(options?: FetchAgentsOptions): Promise<BackendAgentsResult> {
    try {
      const listed = asRecord(await this.transport.request("session/list", {}));
      const rows = Array.isArray(listed.sessions) ? listed.sessions.map(asRecord) : [];
      for (const row of rows) {
        const sessionId = asString(row.sessionId);
        const cwd = asString(row.cwd);
        if (!sessionId || !cwd || this.sessions.has(sessionId)) continue;
        const now = new Date().toISOString();
        this.sessions.set(sessionId, {
          agent: {
            id: sessionId,
            provider: PROVIDER,
            cwd,
            workspaceId: `${PROVIDER}:${cwd}`,
            model: this.defaultModelId,
            status: "idle",
            title: null,
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
          },
          active: false,
          history: [],
          seq: 0,
          epoch: `dsh-${uniqueDshId()}`,
          tools: new Map(),
        });
      }
    } catch {
      // session/list is optional; keep the in-memory sessions we already know.
    }
    const includeArchived = options?.filter?.includeArchived === true;
    const all = [...this.sessions.values()]
      .map((state) => state.agent)
      .filter((agent) => includeArchived || !agent.archivedAt)
      .sort((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""));
    const requested = options?.page?.limit;
    const limit = requested && requested > 0 ? Math.floor(requested) : all.length;
    return {
      entries: all.slice(0, limit).map((agent) => ({ agent })),
      pageInfo: { hasMore: all.length > limit, nextCursor: null },
    };
  }

  async fetchAgent(agentId: string): Promise<{ agent: BackendAgent } | null> {
    if (!agentId) return null;
    let state = this.sessions.get(agentId);
    if (!state) {
      await this.fetchAgents({ filter: { includeArchived: true } }).catch(() => {});
      state = this.sessions.get(agentId);
    }
    return state ? { agent: state.agent } : null;
  }

  async createAgent(options: CreateAgentOptions): Promise<BackendAgent> {
    if (!options.cwd) throw new DshRpcError("RPC_ERROR", "DeepSeek Harness conversations require a working directory.");
    await this.ensureCatalog(options.cwd);
    const response = asRecord(await this.transport.request("session/new", { cwd: options.cwd, mcpServers: [] }));
    const sessionId = asString(response.sessionId);
    if (!sessionId) throw new DshRpcError("PROTOCOL_ERROR", "DeepSeek Harness did not return a session id.");
    const currentModelId = this.applyConfigOptions(response.configOptions);
    const now = new Date().toISOString();
    const state: DshSessionState = {
      agent: {
        id: sessionId,
        provider: PROVIDER,
        cwd: options.cwd,
        workspaceId: `${PROVIDER}:${options.cwd}`,
        model: currentModelId,
        status: "idle",
        title: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
      },
      active: true,
      history: [],
      seq: 0,
      epoch: `dsh-${uniqueDshId()}`,
      tools: new Map(),
    };
    this.sessions.set(sessionId, state);
    if (options.model) {
      await this.setAgentModel(sessionId, options.model).catch(() => {});
    }
    this.publishAgent(sessionId);
    return state.agent;
  }

  async archiveAgent(agentId: string): Promise<void> {
    const state = this.sessions.get(agentId);
    if (!state) return;
    if (state.active) {
      await this.transport.request("session/close", { sessionId: agentId }).catch(() => {});
    }
    state.active = false;
    const now = new Date().toISOString();
    state.agent = { ...state.agent, archivedAt: now, status: "closed", updatedAt: now };
    this.publishAgent(agentId);
  }

  async renameAgent(agentId: string, title: string): Promise<void> {
    const name = title.trim();
    if (!name) throw new DshRpcError("RPC_ERROR", "Conversation name cannot be empty.");
    const state = this.sessions.get(agentId);
    if (!state) return;
    state.agent = { ...state.agent, title: name, updatedAt: new Date().toISOString() };
    this.publishAgent(agentId);
  }

  async cancelAgent(agentId: string): Promise<void> {
    const state = this.sessions.get(agentId);
    if (!state || !state.active) return;
    try {
      this.transport.notify("session/cancel", { sessionId: agentId });
    } catch {
      // Connection already gone.
    }
  }

  async setAgentModel(agentId: string, model: string | null): Promise<void> {
    if (!model) return;
    const state = await this.requireState(agentId);
    const choice = this.findModel(model);
    if (!choice) throw new DshRpcError("RPC_ERROR", `Unknown DeepSeek Harness model "${model}".`);
    await this.ensureActive(state);
    const response = asRecord(await this.transport.request("session/set_config_option", {
      sessionId: agentId,
      configId: "model",
      value: choice.opaque,
    }));
    this.applyConfigOptions(response.configOptions);
    state.agent = { ...state.agent, model: choice.id, updatedAt: new Date().toISOString() };
    this.publishAgent(agentId);
  }

  async sendAgentMessage(
    agentId: string,
    text: string,
    options?: { messageId?: string; attachments?: BackendAttachment[] },
  ): Promise<void> {
    const state = await this.requireState(agentId);
    await this.ensureActive(state);
    const messageId = options?.messageId ?? `clacko-${uniqueDshId()}`;
    const now = new Date().toISOString();
    state.agent = { ...state.agent, status: "running", updatedAt: now };
    this.publishAgent(agentId);
    this.emitTimeline(state, { type: "user_message", text, messageId });
    this.emit(state, { type: "turn_started" });
    void this.transport.request(
      "session/prompt",
      { sessionId: agentId, prompt: [{ type: "text", text }] },
      { noTimeout: true },
    ).then((raw) => {
      const current = this.sessions.get(agentId);
      if (!current) return;
      const stopReason = asString(asRecord(raw).stopReason);
      current.agent = { ...current.agent, status: "idle", updatedAt: new Date().toISOString() };
      this.emit(current, { type: stopReason === "cancelled" ? "turn_canceled" : "turn_completed" });
      this.publishAgent(agentId);
    }, (error) => {
      const current = this.sessions.get(agentId);
      if (!current) return;
      const message = error instanceof Error ? error.message : String(error);
      this.emitTimeline(current, { type: "error", message });
      current.agent = { ...current.agent, status: "idle", updatedAt: new Date().toISOString() };
      this.emit(current, { type: "turn_failed" });
      this.publishAgent(agentId);
    });
  }

  async fetchAgentTimeline(agentId: string, options?: FetchAgentTimelineOptions): Promise<BackendAgentTimeline> {
    const state = this.sessions.get(agentId);
    if (!state) {
      return {
        agentId,
        agent: null,
        epoch: `dsh-${agentId}`,
        window: { minSeq: 0, maxSeq: 0, nextSeq: 1 },
        entries: [],
      };
    }
    let entries = state.history;
    if (options?.beforeSeq !== undefined) {
      entries = entries.filter((entry) => entry.seqEnd < options.beforeSeq!);
    }
    const limit = options?.limit && options.limit > 0 ? Math.floor(options.limit) : entries.length;
    const sliced = entries.length > limit ? entries.slice(-limit) : entries;
    return {
      agentId,
      agent: state.agent,
      epoch: state.epoch,
      window: { minSeq: 0, maxSeq: state.seq, nextSeq: state.seq + 1 },
      entries: sliced,
    };
  }

  async fetchDefaultDirectory(): Promise<string | null> {
    try {
      const response = asRecord(await this.transport.request("clacko/home", {}));
      return asString(response.home) ?? null;
    } catch {
      return null;
    }
  }

  listDirectory(cwd: string, path: string): Promise<BackendDirectory> {
    return this.files.listDirectory(cwd, path);
  }

  readFile(cwd: string, path: string): Promise<BackendFile> {
    return this.files.readFile(cwd, path);
  }

  writeTextFile(cwd: string, path: string, text: string): Promise<void> {
    return this.files.writeTextFile(cwd, path, text);
  }

  writeBinaryFile(cwd: string, path: string, bytes: Uint8Array): Promise<void> {
    return this.files.writeBinaryFile(cwd, path, bytes);
  }

  createDirectory(cwd: string, path: string): Promise<void> {
    return this.files.createDirectory(cwd, path);
  }

  async getProvidersSnapshot(options?: { cwd?: string }): Promise<BackendProvidersSnapshot> {
    let error: string | undefined;
    try {
      await this.ensureCatalog(options?.cwd);
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught);
    }
    const models: AgentModelDefinition[] = this.catalog.map((choice) => ({
      id: choice.id,
      label: choice.label,
      provider: PROVIDER,
      ...(choice.description ? { description: choice.description } : {}),
      ...(choice.id === this.defaultModelId ? { isDefault: true } : {}),
    }));
    return {
      entries: [{
        provider: PROVIDER,
        label: "DeepSeek Harness",
        status: models.length > 0 ? "ready" : error ? "error" : "unavailable",
        enabled: models.length > 0,
        ...(models.length === 0 ? { error: error ?? "No DeepSeek Harness models are available." } : {}),
        models,
      }],
    };
  }

  async respondToPermission(
    agentId: string,
    requestId: string,
    response: BackendPermissionResponse,
  ): Promise<void> {
    const pending = this.pendingPermissions.get(requestId);
    if (!pending || pending.sessionId !== agentId) {
      throw new DshRpcError("RPC_ERROR", "This permission request is no longer pending.");
    }
    this.pendingPermissions.delete(requestId);
    let optionId = response.selectedActionId;
    if (!optionId || !pending.options.some((option) => option.optionId === optionId)) {
      const wantsAllow = response.behavior === "allow";
      const matched = pending.options.find((option) => (option.kind ?? "").startsWith(wantsAllow ? "allow" : "reject"));
      optionId = matched?.optionId ?? pending.options[0]?.optionId;
    }
    pending.resolve(optionId
      ? { outcome: { outcome: "selected", optionId } }
      : { outcome: { outcome: "cancelled" } });
    const state = this.sessions.get(agentId);
    if (state) this.emit(state, { type: "permission_resolved" });
  }

  private handleNotification(method: string, params: Record<string, unknown>): void {
    if (this.closed) return;
    if (method !== "session/update") return;
    this.handleSessionUpdate(params);
  }

  private handleSessionUpdate(params: Record<string, unknown>): void {
    const sessionId = asString(params.sessionId);
    if (!sessionId) return;
    const state = this.sessions.get(sessionId);
    if (!state) return;
    const update = asRecord(params.update);
    const kind = asString(update.sessionUpdate);
    switch (kind) {
      case "agent_message_chunk": {
        const text = chunkText(update.content);
        if (!text) return;
        const messageId = asString(update.messageId) ?? `${sessionId}:${state.seq}`;
        this.emitTimeline(state, { type: "assistant_message", text, messageId });
        return;
      }
      case "agent_thought_chunk": {
        const text = chunkText(update.content);
        if (!text) return;
        this.emitTimeline(state, { type: "reasoning", text });
        return;
      }
      case "tool_call": {
        const callId = asString(update.toolCallId) ?? asString(update.id) ?? `tool-${uniqueDshId()}`;
        const name = asString(update.title) ?? asString(update.kind) ?? "tool";
        const detail = toolDetail(update.rawInput, name);
        state.tools.set(callId, { name, status: "running" });
        this.emitTimeline(state, {
          type: "tool_call",
          callId,
          name,
          status: "running",
          ...(detail ? { detail } : {}),
          ...(update.rawInput !== undefined ? { input: update.rawInput } : {}),
        });
        return;
      }
      case "tool_call_update": {
        const callId = asString(update.toolCallId) ?? asString(update.id);
        if (!callId) return;
        const previous = state.tools.get(callId) ?? { name: "tool", status: "running" as const };
        const name = asString(update.title) ?? previous.name;
        const status = mapToolStatus(asString(update.status), previous.status);
        state.tools.set(callId, { name, status });
        this.emitTimeline(state, { type: "tool_call", callId, name, status });
        return;
      }
      case "usage_update": {
        const used = asNumber(update.used);
        const size = asNumber(update.size);
        if (used === undefined && size === undefined) return;
        const usage: BackendUsage = {
          ...(used !== undefined ? { contextUsedTokens: used } : {}),
          ...(size !== undefined ? { contextMaxTokens: size } : {}),
        };
        state.agent = {
          ...state.agent,
          usage: { ...(state.agent.usage ?? {}), ...usage },
          updatedAt: new Date().toISOString(),
        };
        this.emit(state, { type: "usage", usage });
        this.publishAgent(sessionId);
        return;
      }
      default:
        return;
    }
  }

  private handleServerRequest(
    method: string,
    params: Record<string, unknown>,
    rpcId: number | string,
  ): Promise<unknown> {
    if (method !== "session/request_permission") {
      throw new DshRpcError("RPC_ERROR", `Clacko does not handle DeepSeek Harness request ${method}.`, -32601);
    }
    const sessionId = asString(params.sessionId);
    const state = sessionId ? this.sessions.get(sessionId) : undefined;
    if (!sessionId || !state) {
      throw new DshRpcError("RPC_ERROR", "Unknown DeepSeek Harness session for permission request.", -32602);
    }
    const rawOptions = Array.isArray(params.options) ? params.options.map(asRecord) : [];
    const options = rawOptions.map((option) => ({
      optionId: asString(option.optionId),
      name: asString(option.name),
      kind: asString(option.kind),
    }));
    const actions: BackendPermissionAction[] = options.map((option, index) => ({
      id: option.optionId ?? `option-${index}`,
      label: option.name ?? option.optionId ?? `Option ${index + 1}`,
      behavior: (option.kind ?? "").startsWith("reject") ? "deny" : "allow",
    }));
    if (!actions.some((action) => action.behavior === "allow")) {
      actions.unshift({ id: "allow", label: "Allow", behavior: "allow" });
    }
    if (!actions.some((action) => action.behavior === "deny")) {
      actions.push({ id: "deny", label: "Deny", behavior: "deny" });
    }
    const toolCall = asRecord(params.toolCall);
    const title = asString(toolCall.title) ?? asString(toolCall.kind) ?? "Permission required";
    const requestId = `perm_${++this.permissionCounter}`;
    const request: BackendPermissionRequest = {
      id: requestId,
      kind: "tool",
      ...(asString(toolCall.kind) ? { name: asString(toolCall.kind) } : {}),
      title,
      ...(asString(toolCall.toolCallId) ? { description: `Tool call: ${asString(toolCall.toolCallId)}` } : {}),
      actions,
    };
    return new Promise<unknown>((resolve) => {
      this.pendingPermissions.set(requestId, { rpcId, sessionId, options, resolve });
      this.emit(state, { type: "permission_requested", request });
      notify(this.permissionListeners, { agentId: sessionId, request });
    });
  }

  onAgentStream: WriterBackend["onAgentStream"] = (listener) => subscribe(this.streamListeners, listener);
  onAgentUpdate: WriterBackend["onAgentUpdate"] = (listener) => subscribe(this.updateListeners, listener);
  onPermissionRequest: WriterBackend["onPermissionRequest"] = (listener) => subscribe(this.permissionListeners, listener);
}
