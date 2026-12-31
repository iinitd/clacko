import type {
  BackendAgent,
  BackendAgentStreamMessage,
  BackendAgentTimeline,
  BackendAgentUpdateMessage,
  BackendAttachment,
  BackendDirectory,
  BackendFile,
  BackendPermissionRequest,
  BackendPermissionRequestMessage,
  BackendPermissionResponse,
  BackendProvidersSnapshot,
  BackendSessionMode,
  BackendStreamEvent,
  BackendWorkspacesResult,
  ConnectionState,
  CreateAgentOptions,
  FetchAgentsOptions,
  FetchAgentTimelineOptions,
  BackendAgentsResult,
} from "../backend/types.ts";
import { newAgentId, newIdentityId, newWorkspaceId, randomHex } from "./ids.ts";
import {
  MemoryConversationStore,
  MemoryIdentityStore,
  MemoryWorkspaceStore,
  type ConversationPersistence,
  type IdentityPersistence,
  type WorkspacePersistence,
} from "./persistence.ts";
import {
  evaluatePolicy,
  PolicyDeniedError,
  type PolicyAuditEntry,
  type PolicyDocument,
} from "./policy.ts";
import type { AdoptAgentMeta, AgentProvider, ProviderSessionContext } from "./provider.ts";
import { materializeTimeline } from "./timeline.ts";
import type {
  AgentIdentityRecord,
  AgentKind,
  AgentRecord,
  DelegationPolicyRecord,
  TimelineEventRecord,
  WorkspaceRecord,
} from "./types.ts";

interface PendingPolicyApproval {
  agentId: string;
  request: BackendPermissionRequest;
  resolve: (result: "allow" | "deny" | "cancel") => void;
}

interface TimelineState {
  epoch: string;
  nextSeq: number;
  lastSeq: number;
  events: TimelineEventRecord[];
}

export interface ManagerTooling {
  /** Base URL agents and providers can reach this daemon's MCP endpoint on. */
  mcpBaseUrl: string;
  authToken: string;
}

export interface AgentManagerOptions {
  provider: AgentProvider;
  store?: ConversationPersistence;
  identities?: IdentityPersistence;
  workspaces?: WorkspacePersistence;
  tooling?: ManagerTooling;
  /** Directory of the personal agent; the host resolves it              (e.g. ~/.clacko/personal). */
  personalRoot?: string;
  /** Reads the personal policy each time a personal conversation spawns a child. */
  loadPolicy?: () => PolicyDocument | null | Promise<PolicyDocument | null>;
  /** Receives every policy decision (allow/ask/deny and the reader's answer). */
  recordPolicyAudit?: (entry: PolicyAuditEntry) => void;
  /** Entry recorded on delegated conversations when the caller does not set one. */
  channel?: string;
  now?: () => string;
}

export interface CreateAgentMeta {
  /** Long-lived identity that owns the new conversation. */
  agentId?: string;
  /** Convenience when the caller does not know the identity id yet. */
  kind?: AgentKind;
  parentId?: string | null;
  notifyParentOnFinish?: boolean;
  /** Entry that triggered the conversation (e.g. "app", "agent", "schedule"). */
  channel?: string;
  /** Policy action name for delegated/spawned conversations. */
  action?: string;
  /** Task prompt used when the policy needs reader confirmation. */
  prompt?: string;
  /** Pre-resolved authorization, used when a caller already ran the policy check. */
  authorization?: DelegationPolicyRecord;
}

export interface DelegateToWorkspaceInput {
  cwd?: string;
  workspaceId?: string;
  name?: string;
  prompt: string;
  title?: string;
  provider?: string;
  model?: string;
  mode?: string;
  notifyOnFinish?: boolean;
  channel?: string;
}

function normalizeCwd(cwd: string): string {
  const trimmed = cwd.trim().replace(/\\/g, "/");
  if (trimmed.length <= 1) return trimmed;
  return trimmed.replace(/\/+$/, "");
}

function defaultWorkspaceName(cwd: string): string {
  const parts = normalizeCwd(cwd).split("/").filter(Boolean);
  return parts[parts.length - 1] ?? cwd;
}

function toBackendAgent(record: AgentRecord): BackendAgent {
  return {
    id: record.id,
    agentId: record.agentId,
    kind: record.kind,
    provider: record.provider,
    ...(record.modeId ? { modeId: record.modeId } : {}),
    cwd: record.cwd,
    ...(record.workspaceId ? { workspaceId: record.workspaceId } : {}),
    model: record.model,
    status: record.status,
    title: record.title,
    ...(record.parentId ? { parentId: record.parentId } : {}),
    ...(record.delegation ? { delegation: structuredClone(record.delegation) } : {}),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    archivedAt: record.archivedAt ?? null,
    ...(record.usage ? { usage: record.usage } : {}),
  };
}

function notify<T>(listeners: Set<(value: T) => void>, value: T): void {
  for (const listener of [...listeners]) {
    if (!listeners.has(listener)) continue;
    try {
      listener(value);
    } catch {
      // A broken subscriber must not stop the rest.
    }
  }
}

/**
 * Owns the daemon's agents: records, lifecycle state, timeline event logs and
 * the mapping to provider sessions. Providers only see their own session ids;
 * clients only see daemon-owned agent ids.
 */
export class AgentManager {
  readonly provider: AgentProvider;
  readonly store: ConversationPersistence;
  private readonly identitiesStore: IdentityPersistence;
  private readonly workspacesStore: WorkspacePersistence;
  private readonly tooling: ManagerTooling | undefined;
  private readonly personalRoot: string;
  private readonly loadPolicy: AgentManagerOptions["loadPolicy"];
  private readonly recordPolicyAudit: AgentManagerOptions["recordPolicyAudit"];
  private readonly channel: string;
  private readonly now: () => string;
  private readonly pendingNotices = new Map<string, string[]>();
  private readonly promptWatchers = new Map<string, Set<string>>();
  private readonly pendingApprovals = new Map<string, PendingPolicyApproval>();
  private readonly flushing = new Set<string>();
  private readonly records = new Map<string, AgentRecord>();
  private readonly timelines = new Map<string, TimelineState>();
  private readonly bySession = new Map<string, string>();
  private readonly identities = new Map<string, AgentIdentityRecord>();
  private readonly workspaces = new Map<string, WorkspaceRecord>();
  private readonly timelineEpochs = new Map<string, string>();

  private readonly streamListeners = new Set<(message: BackendAgentStreamMessage) => void>();
  private readonly updateListeners = new Set<(message: BackendAgentUpdateMessage) => void>();
  private readonly permissionListeners = new Set<(message: BackendPermissionRequestMessage) => void>();
  private readonly unsubscribers: Array<() => void> = [];
  private started = false;
  private closed = false;

  constructor(options: AgentManagerOptions) {
    this.provider = options.provider;
    this.store = options.store ?? new MemoryConversationStore();
    this.identitiesStore = options.identities ?? new MemoryIdentityStore();
    this.workspacesStore = options.workspaces ?? new MemoryWorkspaceStore();
    this.tooling = options.tooling;
    this.personalRoot = options.personalRoot ?? "personal";
    this.loadPolicy = options.loadPolicy;
    this.recordPolicyAudit = options.recordPolicyAudit;
    this.channel = options.channel ?? "app";
    this.now = options.now ?? (() => new Date().toISOString());
  }

  get providerKind(): string {
    return this.provider.kind;
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.loadLocalState();
    this.subscribeProvider();
    await this.refreshFromProvider();
  }

  private loadLocalState(): void {
    for (const workspace of this.workspacesStore.loadAll()) {
      if (!this.workspaces.has(workspace.id)) this.workspaces.set(workspace.id, workspace);
    }
    for (const identity of this.identitiesStore.loadAll()) {
      if (!this.identities.has(identity.id)) this.identities.set(identity.id, identity);
    }
    for (const record of this.store.loadRecords()) {
      if (record.id && this.records.has(record.id)) continue;
      if (!record.timelineEpoch) {
        record.timelineEpoch = `epoch-${randomHex(6)}`;
      }
      // Records written before the identity/conversation split get adopted by
      // the workspace agent for their cwd, keeping their ids and timelines.
      if (!record.agentId || !record.kind) {
        const identity = this.ensureWorkspaceAgentInternal({ cwd: record.cwd });
        record.agentId = identity.id;
        record.kind = "workspace";
        record.workspaceId = identity.workspaceId;
        this.store.saveRecord(record);
      }
      this.records.set(record.id, record);
      this.timelineEpochs.set(record.id, record.timelineEpoch);
      if (record.providerSessionId && !this.bySession.has(record.providerSessionId)) {
        this.bySession.set(record.providerSessionId, record.id);
      }
      const events = this.store.loadTimelineEvents(record.id);
      const lastSeq = events.reduce((max, entry) => Math.max(max, entry.seq), 0);
      this.timelines.set(record.id, {
        epoch: record.timelineEpoch,
        nextSeq: lastSeq + 1,
        lastSeq,
        events,
      });
    }
  }

  /** All workspaces, oldest first. */
  listWorkspaces(): WorkspaceRecord[] {
    return [...this.workspaces.values()]
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((workspace) => structuredClone(workspace));
  }

  /** Identity owning a conversation. */
  getIdentity(identityId: string): AgentIdentityRecord | null {
    const identity = this.identities.get(identityId);
    return identity ? structuredClone(identity) : null;
  }

  listIdentities(): AgentIdentityRecord[] {
    return [...this.identities.values()]
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((identity) => structuredClone(identity));
  }

  private saveWorkspace(workspace: WorkspaceRecord): void {
    this.workspaces.set(workspace.id, workspace);
    this.workspacesStore.save(workspace);
  }

  private saveIdentity(identity: AgentIdentityRecord): void {
    this.identities.set(identity.id, identity);
    this.identitiesStore.save(identity);
  }

  ensureWorkspace(cwd: string, name?: string): WorkspaceRecord {
    const normalized = normalizeCwd(cwd);
    const existing = [...this.workspaces.values()].find((workspace) => workspace.cwd === normalized && !workspace.archivedAt);
    if (existing) return structuredClone(existing);
    const timestamp = this.now();
    const workspace: WorkspaceRecord = {
      id: newWorkspaceId(),
      cwd: normalized,
      name: name?.trim() || defaultWorkspaceName(normalized),
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.saveWorkspace(workspace);
    return structuredClone(workspace);
  }

  private ensureWorkspaceAgentInternal(input: { cwd?: string; workspaceId?: string; name?: string }): AgentIdentityRecord {
    const workspace = input.workspaceId
      ? this.workspaces.get(input.workspaceId)
      : this.ensureWorkspace(input.cwd ?? "");
    if (!workspace) throw new Error(`Workspace "${input.workspaceId}" was not found.`);
    const existing = [...this.identities.values()].find(
      (identity) => identity.kind === "workspace" && identity.workspaceId === workspace.id && !identity.archivedAt,
    );
    if (existing) return existing;
    const timestamp = this.now();
    const identity: AgentIdentityRecord = {
      id: newIdentityId(),
      kind: "workspace",
      workspaceId: workspace.id,
      cwd: workspace.cwd,
      name: input.name?.trim() || workspace.name,
      provider: this.provider.kind,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.saveIdentity(identity);
    return identity;
  }

  /** One persistent workspace agent per workspace. */
  ensureWorkspaceAgent(input: { cwd?: string; workspaceId?: string; name?: string }): AgentIdentityRecord {
    return structuredClone(this.ensureWorkspaceAgentInternal(input));
  }

  /** One persistent personal agent for the host. */
  ensurePersonalAgent(): AgentIdentityRecord {
    const existing = [...this.identities.values()].find(
      (identity) => identity.kind === "personal" && !identity.archivedAt,
    );
    if (existing) {
      const cwd = normalizeCwd(this.personalRoot);
      if (existing.cwd !== cwd) {
        existing.cwd = cwd;
        existing.updatedAt = this.now();
        this.saveIdentity(existing);
      }
      return structuredClone(existing);
    }
    const timestamp = this.now();
    const identity: AgentIdentityRecord = {
      id: newIdentityId(),
      kind: "personal",
      cwd: normalizeCwd(this.personalRoot),
      name: "Personal",
      provider: this.provider.kind,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.saveIdentity(identity);
    return structuredClone(identity);
  }

  /** All personal roles (bots) known to this host, oldest first. */
  listPersonalAgents(): AgentIdentityRecord[] {
    return [...this.identities.values()]
      .filter((identity) => identity.kind === "personal" && !identity.archivedAt)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((identity) => structuredClone(identity));
  }

  private assertUniqueBotName(name: string, exceptId?: string): void {
    const key = name.trim().toLowerCase();
    const clash = [...this.identities.values()].some(
      (identity) =>
        identity.kind === "personal" &&
        identity.id !== exceptId &&
        !identity.archivedAt &&
        identity.name.trim().toLowerCase() === key,
    );
    if (clash) throw new Error(`A bot named "${name.trim()}" already exists.`);
  }

  /** Create an additional personal role (bot) sharing the same computer root. */
  createPersonalIdentity(name: string, avatar?: string): AgentIdentityRecord {
    const clean = name.trim();
    if (!clean) throw new Error("Bot name cannot be empty.");
    this.assertUniqueBotName(clean);
    const timestamp = this.now();
    const identity: AgentIdentityRecord = {
      id: newIdentityId(),
      kind: "personal",
      cwd: normalizeCwd(this.personalRoot),
      name: clean,
      ...(avatar?.trim() ? { avatar: avatar.trim() } : {}),
      provider: this.provider.kind,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.saveIdentity(identity);
    return structuredClone(identity);
  }

  renameIdentity(identityId: string, name: string): AgentIdentityRecord {
    const identity = this.identities.get(identityId);
    if (!identity) throw new Error(`Agent identity "${identityId}" was not found.`);
    const clean = name.trim();
    if (!clean) throw new Error("Bot name cannot be empty.");
    this.assertUniqueBotName(clean, identityId);
    identity.name = clean;
    identity.updatedAt = this.now();
    this.saveIdentity(identity);
    return structuredClone(identity);
  }

  setIdentityAvatar(identityId: string, avatar?: string | null): AgentIdentityRecord {
    const identity = this.identities.get(identityId);
    if (!identity) throw new Error(`Agent identity "${identityId}" was not found.`);
    const clean = avatar?.trim();
    if (clean) identity.avatar = clean;
    else delete identity.avatar;
    identity.updatedAt = this.now();
    this.saveIdentity(identity);
    return structuredClone(identity);
  }

  archiveIdentity(identityId: string): AgentIdentityRecord {
    const identity = this.identities.get(identityId);
    if (!identity) throw new Error(`Agent identity "${identityId}" was not found.`);
    if (!identity.archivedAt) {
      identity.archivedAt = this.now();
      identity.updatedAt = identity.archivedAt;
      this.saveIdentity(identity);
    }
    return structuredClone(identity);
  }

  /** Workspace agent and workspace for a normalized cwd, creating both if needed. */
  ensureWorkspaceAgentForCwd(cwd: string, name?: string): {
    workspace: WorkspaceRecord;
    identity: AgentIdentityRecord;
  } {
    const workspace = this.ensureWorkspace(cwd, name);
    const identity = this.ensureWorkspaceAgent({ workspaceId: workspace.id, ...(name ? { name } : {}) });
    return { workspace, identity };
  }

  private subscribeProvider(): void {
    this.unsubscribers.push(
      this.provider.onSessionStream((message) => this.handleStream(message)),
      this.provider.onSessionUpdate((message) => this.handleUpdate(message)),
      this.provider.onPermissionRequest((message) => this.handlePermission(message)),
    );
  }

  private async refreshFromProvider(): Promise<void> {
    for (const record of this.records.values()) {
      if (record.archivedAt) continue;
      try {
        const session = await this.provider.fetchSession(record.providerSessionId);
        if (session) {
          if (this.applyProviderSnapshot(record, session)) this.store.saveRecord(record);
        } else if (this.setStatus(record, "closed")) {
          this.store.saveRecord(record);
        }
      } catch {
        if (this.setStatus(record, "closed")) this.store.saveRecord(record);
      }
    }
  }

  private setStatus(record: AgentRecord, status: AgentRecord["status"]): boolean {
    if (record.status === status) return false;
    record.status = status;
    return true;
  }

  private applyProviderSnapshot(record: AgentRecord, session: BackendAgent): boolean {
    let changed = false;
    const assign = <K extends keyof AgentRecord>(key: K, value: AgentRecord[K]): void => {
      if (record[key] !== value) {
        record[key] = value;
        changed = true;
      }
    };

    assign("title", session.title ?? null);
    const model = session.model ?? record.model ?? null;
    if (model !== record.model) assign("model", model);
    if (session.modeId && session.modeId !== record.modeId) assign("modeId", session.modeId);
    // workspaceId belongs to daemon-owned workspaces; a provider's own project
    // id must not replace it.
    if (session.status && session.status !== record.status) assign("status", session.status);
    if (session.usage && JSON.stringify(session.usage) !== JSON.stringify(record.usage)) {
      assign("usage", session.usage);
    }
    if (session.archivedAt && session.archivedAt !== record.archivedAt) assign("archivedAt", session.archivedAt);
    return changed;
  }

  private handleStream(message: BackendAgentStreamMessage): void {
    if (this.closed) return;
    const agentId = this.bySession.get(message.agentId);
    if (!agentId) return;
    const record = this.records.get(agentId);
    const timeline = this.timelines.get(agentId);
    if (!record || !timeline) return;

    const seq = timeline.nextSeq++;
    timeline.lastSeq = seq;
    const timestamp = new Date().toISOString();
    const logged: TimelineEventRecord = { seq, timestamp, event: message.event };
    timeline.events.push(logged);
    this.store.appendTimelineEvent(agentId, logged);

    let changed = false;
    const event = message.event;
    switch (event.type) {
      case "turn_started":
        if (record.delegation?.finishedAt) {
          delete record.delegation.finishedAt;
          changed = true;
        }
        changed = this.setStatus(record, "running") || changed;
        break;
      case "turn_completed":
      case "turn_canceled":
        changed = this.setStatus(record, "idle");
        if (record.lastError !== undefined) {
          record.lastError = undefined;
          changed = true;
        }
        break;
      case "turn_failed":
        changed = this.setStatus(record, "error");
        break;
      case "usage":
        if (event.usage) {
          record.usage = { ...record.usage, ...event.usage };
          changed = true;
        }
        break;
      case "permission_requested":
        if (!record.requiresAttention) {
          record.requiresAttention = true;
          changed = true;
        }
        break;
      case "permission_resolved":
        if (record.requiresAttention) {
          record.requiresAttention = false;
          changed = true;
        }
        break;
      case "timeline":
        if (event.item.type === "error") {
          record.lastError = event.item.message;
          changed = true;
        }
        break;
      default:
        break;
    }

    if (
      (event.type === "turn_completed" || event.type === "turn_failed" || event.type === "turn_canceled") &&
      record.delegation
    ) {
      record.delegation.finishedAt = timestamp;
      changed = true;
    }

    if (changed) {
      record.updatedAt = timestamp;
      this.store.saveRecord(record);
    }
    notify(this.streamListeners, { agentId, event, seq, epoch: timeline.epoch });
    if (changed) notify(this.updateListeners, { agentId, agent: toBackendAgent(record) });

    if (event.type === "permission_requested") {
      this.notifyParentOfPermission(record, event.request);
    }
    if (event.type === "turn_completed" || event.type === "turn_failed" || event.type === "turn_canceled") {
      this.notifyOnTerminal(record, event.type);
      void this.flushPendingNotices(agentId);
    }
  }

  private handleUpdate(message: BackendAgentUpdateMessage): void {
    if (this.closed) return;
    const agentId = this.bySession.get(message.agentId);
    if (!agentId) return;
    const record = this.records.get(agentId);
    if (!record) return;
    if (!this.applyProviderSnapshot(record, message.agent)) return;
    record.updatedAt = new Date().toISOString();
    this.store.saveRecord(record);
    notify(this.updateListeners, { agentId, agent: toBackendAgent(record) });
  }

  private handlePermission(message: BackendPermissionRequestMessage): void {
    if (this.closed) return;
    const agentId = this.bySession.get(message.agentId);
    if (!agentId) return;
    const record = this.records.get(agentId);
    if (!record) return;
    if (!record.requiresAttention) {
      record.requiresAttention = true;
      record.updatedAt = new Date().toISOString();
      this.store.saveRecord(record);
      notify(this.updateListeners, { agentId, agent: toBackendAgent(record) });
    }
    notify(this.permissionListeners, { agentId, request: message.request });
  }

  private requireRecord(agentId: string): AgentRecord {
    const record = this.records.get(agentId);
    if (!record) throw new Error(`Agent "${agentId}" was not found.`);
    return record;
  }

  private touch(record: AgentRecord): void {
    record.updatedAt = new Date().toISOString();
    this.store.saveRecord(record);
    notify(this.updateListeners, { agentId: record.id, agent: toBackendAgent(record) });
  }

  /** Append a core-originated event (policy approval) to a conversation timeline. */
  private appendEvent(record: AgentRecord, event: BackendStreamEvent): TimelineEventRecord {
    const timeline = this.timelines.get(record.id);
    if (!timeline) throw new Error(`Agent "${record.id}" timeline was not found.`);
    const seq = timeline.nextSeq++;
    timeline.lastSeq = seq;
    const logged: TimelineEventRecord = { seq, timestamp: this.now(), event };
    timeline.events.push(logged);
    this.store.appendTimelineEvent(record.id, logged);
    notify(this.streamListeners, { agentId: record.id, event, seq, epoch: timeline.epoch });
    return logged;
  }

  private audit(entry: PolicyAuditEntry): void {
    try {
      this.recordPolicyAudit?.(entry);
    } catch (error) {
      console.log("[core] policy audit failed", {
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private settleApprovalTimeline(agentId: string): void {
    const record = this.records.get(agentId);
    if (!record) return;
    this.appendEvent(record, { type: "permission_resolved" });
    record.requiresAttention = false;
    this.touch(record);
  }

  private cancelPendingApprovals(agentId: string): void {
    for (const [requestId, pending] of [...this.pendingApprovals.entries()]) {
      if (pending.agentId !== agentId) continue;
      this.pendingApprovals.delete(requestId);
      this.settleApprovalTimeline(agentId);
      pending.resolve("cancel");
    }
  }

  /**
   * Apply the personal policy before a personal conversation starts a child.
   * `allow` and `deny` resolve immediately; `ask` waits on a permission card
   * rendered in the calling conversation and answered by the reader.
   */
  private async authorizeChild(
    caller: AgentRecord,
    target: { action: string; cwd?: string; provider?: string; prompt?: string },
  ): Promise<DelegationPolicyRecord> {
    if (caller.kind !== "personal") {
      return { action: target.action, decision: "allow", rule: "not-personal", decidedAt: this.now() };
    }
    let document: PolicyDocument | null = null;
    if (this.loadPolicy) {
      try {
        document = await this.loadPolicy();
      } catch (error) {
        console.log("[core] policy load failed", {
          message: error instanceof Error ? error.message : String(error),
        });
        document = { default: "ask", rules: [] };
      }
    }
    const cwd = target.cwd ? normalizeCwd(target.cwd) : undefined;
    const verdict = evaluatePolicy(document, {
      action: target.action,
      ...(cwd ? { cwd } : {}),
      ...(target.provider ? { provider: target.provider } : {}),
    });
    const baseAudit = {
      action: target.action,
      ...(cwd ? { cwd } : {}),
      ...(target.provider ? { provider: target.provider } : {}),
      callerId: caller.id,
      callerAgentId: caller.agentId,
    };
    if (verdict.decision === "deny") {
      this.audit({
        timestamp: this.now(),
        ...baseAudit,
        decision: "deny",
        rule: verdict.rule,
        ...(verdict.note ? { note: verdict.note } : {}),
        approvedBy: "policy",
        outcome: "denied",
      });
      throw new PolicyDeniedError(
        `Policy denied ${target.action} for ${cwd ?? "this target"} (${verdict.rule}${verdict.note ? `: ${verdict.note}` : ""}).`,
        verdict.rule,
      );
    }
    if (verdict.decision === "allow") {
      return {
        action: target.action,
        decision: "allow",
        rule: verdict.rule,
        ...(verdict.note ? { note: verdict.note } : {}),
        approvedBy: "policy",
        decidedAt: this.now(),
      };
    }
    const requestId = `policy-${randomHex(8)}`;
    const lines = [
      `Action: ${target.action}`,
      `Directory: ${cwd ?? "(none)"}`,
      `Provider: ${target.provider ?? "(default)"}`,
      `Rule: ${verdict.rule}${verdict.note ? ` — ${verdict.note}` : ""}`,
      ...(target.prompt
        ? [`Task: ${target.prompt.length > 400 ? `${target.prompt.slice(0, 400)}…` : target.prompt}`]
        : []),
    ];
    const request: BackendPermissionRequest = {
      id: requestId,
      kind: "other",
      name: "policy",
      source: "policy",
      title: `Allow ${target.action}?`,
      description: lines.join("\n"),
      actions: [
        { id: "allow", label: "Allow", behavior: "allow" },
        { id: "deny", label: "Deny", behavior: "deny" },
      ],
    };
    const liveCaller = this.records.get(caller.id) ?? caller;
    const result = await new Promise<"allow" | "deny" | "cancel">((resolve) => {
      this.pendingApprovals.set(requestId, { agentId: liveCaller.id, request, resolve });
      this.appendEvent(liveCaller, { type: "permission_requested", request });
      liveCaller.requiresAttention = true;
      this.touch(liveCaller);
      notify(this.permissionListeners, { agentId: liveCaller.id, request });
    });
    const timestamp = this.now();
    if (result !== "allow") {
      this.audit({
        timestamp,
        ...baseAudit,
        decision: "ask",
        rule: verdict.rule,
        ...(verdict.note ? { note: verdict.note } : {}),
        approvedBy: "user",
        outcome: result === "cancel" ? "canceled" : "denied",
      });
      throw new PolicyDeniedError(
        result === "cancel"
          ? `The ${target.action} action was canceled before approval.`
          : `The reader denied ${target.action}.`,
        verdict.rule,
        "ask",
      );
    }
    return {
      action: target.action,
      decision: "ask",
      rule: verdict.rule,
      ...(verdict.note ? { note: verdict.note } : {}),
      approvedBy: "user",
      decidedAt: timestamp,
    };
  }

  private resolveIdentityForNewConversation(options: CreateAgentOptions, meta?: CreateAgentMeta): AgentIdentityRecord {
    if (meta?.agentId) {
      const identity = this.identities.get(meta.agentId);
      if (!identity) throw new Error(`Agent identity "${meta.agentId}" was not found.`);
      return identity;
    }
    if (meta?.kind === "personal") return this.ensurePersonalAgent();
    if (options.workspaceId) {
      const existing = this.workspaces.get(options.workspaceId);
      if (existing) return this.ensureWorkspaceAgentInternal({ workspaceId: existing.id });
    }
    return this.ensureWorkspaceAgentInternal({ cwd: options.cwd });
  }

  async createAgent(options: CreateAgentOptions, meta?: CreateAgentMeta): Promise<BackendAgent> {
    const parent = meta?.parentId ? this.records.get(meta.parentId) : undefined;
    const action = meta?.action ?? "create_agent";
    const channel = meta?.channel ?? this.channel;
    let authorization = meta?.authorization;
    if (parent?.kind === "personal" && !authorization) {
      authorization = await this.authorizeChild(parent, {
        action,
        cwd: options.cwd,
        provider: options.provider,
        ...(meta?.prompt ? { prompt: meta.prompt } : {}),
      });
    }
    const identity = this.resolveIdentityForNewConversation(options, meta);
    const id = newAgentId();
    const cwd = identity.kind === "personal" ? identity.cwd : (identity.cwd || normalizeCwd(options.cwd));
    const sessionOptions: CreateAgentOptions = {
      ...options,
      agentId: identity.id,
      cwd,
      ...(identity.workspaceId ? { workspaceId: identity.workspaceId } : {}),
    };
    const context: ProviderSessionContext = {
      agentId: id,
      kind: identity.kind,
      ...(identity.workspaceId ? { workspaceId: identity.workspaceId } : {}),
      ...(this.tooling
        ? {
            mcpServer: {
              name: "clacko",
              url: `${this.tooling.mcpBaseUrl.replace(/\/+$/, "")}/mcp/agents/${id}`,
              headers: { Authorization: `Bearer ${this.tooling.authToken}` },
            },
          }
        : {}),
    };
    let session: BackendAgent;
    try {
      session = await this.provider.createSession(sessionOptions, context);
      if (!session?.id) throw new Error("The provider did not return a session id.");
    } catch (error) {
      if (parent?.kind === "personal" && authorization) {
        this.audit({
          timestamp: this.now(),
          action: authorization.action,
          decision: authorization.decision,
          rule: authorization.rule,
          ...(authorization.note ? { note: authorization.note } : {}),
          cwd: normalizeCwd(cwd),
          provider: options.provider,
          callerId: parent.id,
          callerAgentId: parent.agentId,
          approvedBy: authorization.approvedBy ?? "policy",
          outcome: "error",
        });
      }
      throw error;
    }
    const now = this.now();
    const policy = authorization ?? {
      action,
      decision: "allow" as const,
      rule: parent?.kind === "personal" ? "no-policy" : "not-personal",
      approvedBy: "policy" as const,
      decidedAt: now,
    };
    const delegation = parent
      ? {
          callerId: parent.id,
          ...(parent.agentId ? { callerAgentId: parent.agentId } : {}),
          channel,
          action: policy.action,
          policy: {
            decision: policy.decision,
            rule: policy.rule,
            ...(policy.note ? { note: policy.note } : {}),
            ...(policy.approvedBy ? { approvedBy: policy.approvedBy } : {}),
            decidedAt: policy.decidedAt,
          },
          startedAt: now,
        }
      : undefined;
    const record: AgentRecord = {
      id,
      agentId: identity.id,
      kind: identity.kind,
      provider: session.provider || this.provider.kind,
      providerSessionId: session.id,
      cwd: identity.kind === "personal" ? identity.cwd : (session.cwd || cwd),
      ...(identity.workspaceId ? { workspaceId: identity.workspaceId } : {}),
      model: session.model ?? options.model ?? identity.model ?? null,
      ...(session.modeId ? { modeId: session.modeId } : {}),
      status: session.status,
      title: session.title ?? null,
      parentId: meta?.parentId ?? null,
      ...(delegation ? { delegation } : {}),
      ...(meta?.notifyParentOnFinish ? { notifyParentOnFinish: true } : {}),
      createdAt: session.createdAt || now,
      updatedAt: now,
      archivedAt: null,
      timelineEpoch: `epoch-${randomHex(6)}`,
    };
    this.records.set(id, record);
    this.timelineEpochs.set(id, record.timelineEpoch);
    this.bySession.set(record.providerSessionId, id);
    this.timelines.set(id, { epoch: record.timelineEpoch, nextSeq: 1, lastSeq: 0, events: [] });
    this.store.saveRecord(record);
    if (parent?.kind === "personal" && authorization) {
      this.audit({
        timestamp: now,
        action: authorization.action,
        decision: authorization.decision,
        rule: authorization.rule,
        ...(authorization.note ? { note: authorization.note } : {}),
        cwd: normalizeCwd(cwd),
        provider: options.provider,
        callerId: parent.id,
        callerAgentId: parent.agentId,
        childId: record.id,
        approvedBy: authorization.approvedBy ?? "policy",
        outcome: "allowed",
      });
    }
    const agent = toBackendAgent(record);
    notify(this.updateListeners, { agentId: id, agent });
    return agent;
  }

  /**
   * Register an existing provider session (and optional history) as a core
   * conversation without creating a new provider session. Used to migrate
   * sessions that a provider already persisted before the core existed.
   */
  async adoptAgent(session: BackendAgent, meta?: AdoptAgentMeta): Promise<BackendAgent> {
    if (session.id && this.bySession.has(session.id)) {
      const existing = this.records.get(this.bySession.get(session.id)!);
      if (existing) return toBackendAgent(existing);
    }
    let identity: AgentIdentityRecord;
    if (meta?.agentId) {
      const found = this.identities.get(meta.agentId);
      if (!found) throw new Error(`Agent identity "${meta.agentId}" was not found.`);
      identity = found;
    } else if (meta?.kind === "personal") {
      identity = this.ensurePersonalAgent();
    } else {
      identity = this.ensureWorkspaceAgentInternal({ cwd: session.cwd });
    }
    const cwd = identity.kind === "personal" ? identity.cwd : (session.cwd || identity.cwd);
    const timestamp = session.createdAt || this.now();
    const record: AgentRecord = {
      id: meta?.id ?? newAgentId(),
      agentId: identity.id,
      kind: identity.kind,
      provider: session.provider || this.provider.kind,
      providerSessionId: session.id,
      cwd,
      ...(identity.workspaceId ? { workspaceId: identity.workspaceId } : {}),
      model: session.model ?? identity.model ?? null,
      ...(session.modeId ? { modeId: session.modeId } : {}),
      status: session.status,
      title: session.title ?? null,
      parentId: meta?.parentId ?? null,
      ...(meta?.notifyParentOnFinish ? { notifyParentOnFinish: true } : {}),
      createdAt: timestamp,
      updatedAt: session.updatedAt || this.now(),
      archivedAt: session.archivedAt ?? null,
      timelineEpoch: `epoch-${randomHex(6)}`,
    };
    const events: TimelineEventRecord[] = [];
    let seq = 0;
    for (const entry of meta?.timeline ?? []) {
      seq += 1;
      events.push({
        seq,
        timestamp: entry.timestamp,
        event: { type: "timeline", item: entry.item },
      });
    }
    this.records.set(record.id, record);
    this.timelineEpochs.set(record.id, record.timelineEpoch);
    this.bySession.set(record.providerSessionId, record.id);
    this.timelines.set(record.id, {
      epoch: record.timelineEpoch,
      nextSeq: seq + 1,
      lastSeq: seq,
      events,
    });
    this.store.saveRecord(record);
    for (const event of events) this.store.appendTimelineEvent(record.id, event);
    const agent = toBackendAgent(record);
    notify(this.updateListeners, { agentId: record.id, agent });
    return agent;
  }

  /**
   * Start a task in a workspace agent's new conversation and notify the
   * caller's conversation when it finishes. Each delegation is a fresh
   * conversation under the same persistent workspace agent.
   */
  async delegateToWorkspace(
    callerConversationId: string,
    input: DelegateToWorkspaceInput,
  ): Promise<{ workspaceId: string; agentId: string; conversationId: string; status: string }> {
    const caller = this.getRecord(callerConversationId);
    if (!caller) throw new Error(`Caller agent "${callerConversationId}" was not found.`);
    const existingWorkspace = input.workspaceId ? this.workspaces.get(input.workspaceId) : undefined;
    if (input.workspaceId && !existingWorkspace) {
      throw new Error(`Workspace "${input.workspaceId}" was not found.`);
    }
    const cwd = existingWorkspace?.cwd ?? input.cwd ?? (caller.kind === "workspace" ? caller.cwd : undefined);
    if (!existingWorkspace && !cwd) {
      throw new Error("delegate_to_workspace requires a cwd or workspaceId.");
    }
    const existingIdentity = existingWorkspace
      ? [...this.identities.values()].find(
          (identity) => identity.kind === "workspace" && identity.workspaceId === existingWorkspace.id && !identity.archivedAt,
        )
      : undefined;
    // A delegated conversation runs on the caller's provider and model unless
    // the caller overrides them. Identity.provider is only a provider kind, and
    // an empty model falls back to the backend's first listed model, which may
    // not be the one the user chose.
    const provider = input.provider ?? caller.provider ?? existingIdentity?.provider ?? this.provider.kind;
    const model = input.model ?? caller.model ?? existingIdentity?.model ?? undefined;
    const authorization = await this.authorizeChild(caller, {
      action: "delegate_to_workspace",
      cwd: existingWorkspace?.cwd ?? cwd,
      provider,
      prompt: input.prompt,
    });
    const workspace = existingWorkspace ?? this.ensureWorkspace(cwd!);
    const identity = this.ensureWorkspaceAgentInternal({ workspaceId: workspace.id, ...(input.name ? { name: input.name } : {}) });
    const agent = await this.createAgent(
      {
        provider,
        cwd: workspace.cwd,
        workspaceId: workspace.id,
        ...(model ? { model } : {}),
        ...(input.mode ? { mode: input.mode } : {}),
      },
      {
        agentId: identity.id,
        parentId: callerConversationId,
        notifyParentOnFinish: input.notifyOnFinish !== false,
        action: "delegate_to_workspace",
        channel: input.channel ?? this.channel,
        prompt: input.prompt,
        authorization,
      },
    );
    if (input.title) {
      try {
        await this.renameAgent(agent.id, input.title);
      } catch {
        // Titles are optional; providers without rename still get the task.
      }
    }
    await this.sendAgentMessage(agent.id, input.prompt);
    return {
      workspaceId: workspace.id,
      agentId: identity.id,
      conversationId: agent.id,
      status: "running",
    };
  }

  /** Add an assistant-only message to a conversation timeline (e.g. role onboarding). */
  appendAssistantMessage(conversationId: string, text: string): void {
    const record = this.requireRecord(conversationId);
    if (!text.trim()) throw new Error("Assistant message cannot be empty.");
    this.appendEvent(record, {
      type: "timeline",
      item: { type: "assistant_message", text: text.trim(), replace: true },
    });
    record.updatedAt = this.now();
    this.store.saveRecord(record);
  }

  /** Reassign or relabel a host-owned conversation, e.g. when migrating legacy scopes. */
  updateConversation(
    conversationId: string,
    patch: { agentId?: string; kind?: AgentKind; cwd?: string; workspaceId?: string | null },
  ): AgentRecord {
    const record = this.requireRecord(conversationId);
    if (patch.agentId !== undefined) record.agentId = patch.agentId;
    if (patch.kind !== undefined) record.kind = patch.kind;
    if (patch.cwd !== undefined) record.cwd = patch.cwd;
    if (patch.workspaceId !== undefined) {
      if (patch.workspaceId === null) delete record.workspaceId;
      else record.workspaceId = patch.workspaceId;
    }
    record.updatedAt = this.now();
    this.store.saveRecord(record);
    notify(this.updateListeners, { agentId: record.id, agent: toBackendAgent(record) });
    return structuredClone(record);
  }

  /** A copy of one local record (no provider round-trip). */
  getRecord(agentId: string): AgentRecord | null {
    const record = this.records.get(agentId);
    return record ? structuredClone(record) : null;
  }

  /** Copies of local conversation records, newest activity first, archived excluded by default. */
  listRecords(options?: { includeArchived?: boolean; agentId?: string }): AgentRecord[] {
    const includeArchived = options?.includeArchived ?? false;
    return [...this.records.values()]
      .filter((record) => (includeArchived || !record.archivedAt) && (!options?.agentId || record.agentId === options.agentId))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((record) => structuredClone(record));
  }

  /** Send a prompt on behalf of another agent; optionally notify that caller on finish. */
  async sendAgentPrompt(
    agentId: string,
    text: string,
    options?: { callerAgentId?: string; notifyOnFinish?: boolean; messageId?: string; attachments?: BackendAttachment[] },
  ): Promise<void> {
    const caller = options?.callerAgentId;
    const watch = Boolean(caller && options?.notifyOnFinish !== false && caller !== agentId);
    if (watch && caller) {
      const watchers = this.promptWatchers.get(agentId) ?? new Set<string>();
      watchers.add(caller);
      this.promptWatchers.set(agentId, watchers);
    }
    try {
      await this.sendAgentMessage(agentId, text, {
        ...(options?.messageId ? { messageId: options.messageId } : {}),
        ...(options?.attachments ? { attachments: options.attachments } : {}),
      });
    } catch (error) {
      if (watch && caller) {
        const watchers = this.promptWatchers.get(agentId);
        watchers?.delete(caller);
        if (watchers && watchers.size === 0) this.promptWatchers.delete(agentId);
      }
      throw error;
    }
  }

  /** The newest assistant text in an agent's local timeline, if any. */
  lastAssistantText(agentId: string): string | null {
    const timeline = this.timelines.get(agentId);
    if (!timeline) return null;
    const { entries } = materializeTimeline(timeline.events);
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const item = entries[index]!.item;
      if (item.type === "assistant_message" && item.text.trim()) return item.text;
    }
    return null;
  }

  private queueNotice(targetAgentId: string, text: string): void {
    const record = this.records.get(targetAgentId);
    if (!record || record.archivedAt) return;
    const queue = this.pendingNotices.get(targetAgentId) ?? [];
    queue.push(text);
    this.pendingNotices.set(targetAgentId, queue);
    void this.flushPendingNotices(targetAgentId);
  }

  private async flushPendingNotices(agentId: string): Promise<void> {
    if (this.closed || this.flushing.has(agentId)) return;
    this.flushing.add(agentId);
    try {
      for (;;) {
        const record = this.records.get(agentId);
        if (!record || record.archivedAt || this.closed) {
          this.pendingNotices.delete(agentId);
          return;
        }
        if (record.status === "running") return;
        const queue = this.pendingNotices.get(agentId);
        if (!queue || queue.length === 0) {
          this.pendingNotices.delete(agentId);
          return;
        }
        const text = queue.join("\n\n");
        this.pendingNotices.delete(agentId);
        try {
          await this.provider.sendMessage(record.providerSessionId, text);
        } catch {
          // Keep the notice queued; the next terminal event retries delivery.
          const retry = this.pendingNotices.get(agentId) ?? [];
          retry.unshift(text);
          this.pendingNotices.set(agentId, retry);
          return;
        }
        const current = this.records.get(agentId);
        if (current && current.status !== "running") {
          current.status = "running";
          this.touch(current);
        }
        return;
      }
    } finally {
      this.flushing.delete(agentId);
    }
  }

  private notifyOnTerminal(record: AgentRecord, terminalType: "turn_completed" | "turn_failed" | "turn_canceled"): void {
    const targets = new Set<string>();
    if (record.parentId && record.notifyParentOnFinish) targets.add(record.parentId);
    const watchers = this.promptWatchers.get(record.id);
    if (watchers && watchers.size > 0) {
      for (const watcher of watchers) targets.add(watcher);
      this.promptWatchers.delete(record.id);
    }
    if (targets.size === 0) return;
    const text = this.buildTerminalNotice(record, terminalType);
    for (const target of targets) this.queueNotice(target, text);
  }

  private notifyParentOfPermission(record: AgentRecord, request: { id: string; title?: string; description?: string }): void {
    if (!record.parentId || !record.notifyParentOnFinish) return;
    const lines = [
      `[subagent ${record.id} needs permission]`,
      ...(record.title ? [`Title: ${record.title}`] : []),
      request.title ? `Request: ${request.title}` : `Request id: ${request.id}`,
      ...(request.description ? [`Detail: ${request.description}`] : []),
      `Request id: ${request.id}`,
      `Use respond_to_permission with agentId "${record.id}", requestId "${request.id}" and behavior "allow" or "deny" to answer, or wait for the user.`,
    ];
    this.queueNotice(record.parentId, lines.join("\n"));
  }

  private buildTerminalNotice(record: AgentRecord, terminalType: "turn_completed" | "turn_failed" | "turn_canceled"): string {
    const label = terminalType === "turn_completed"
      ? "finished"
      : terminalType === "turn_failed"
        ? "failed"
        : "was canceled";
    const lines = [`[subagent ${record.id} ${label}]`];
    if (record.title) lines.push(`Title: ${record.title}`);
    const result = terminalType === "turn_completed" ? this.lastAssistantText(record.id)?.trim() : null;
    const error = record.lastError?.trim();
    if (terminalType === "turn_failed" || (!result && error)) {
      if (error) lines.push(`Error: ${error}`);
      else lines.push("Error: The agent failed without reporting a reason.");
    } else if (result) {
      lines.push("Result:");
      lines.push(result.length > 4000 ? `${result.slice(0, 4000)}\n…` : result);
    } else if (terminalType === "turn_canceled") {
      lines.push("The agent was canceled before it produced a final reply.");
    } else {
      lines.push("The agent finished without a final text reply.");
    }
    lines.push(`Use get_agent_status with agentId "${record.id}" to inspect it.`);
    return lines.join("\n");
  }

  async fetchAgents(options?: FetchAgentsOptions & { agentId?: string }): Promise<BackendAgentsResult> {
    const includeArchived = options?.filter?.includeArchived ?? false;
    const list = [...this.records.values()].filter(
      (record) => (includeArchived || !record.archivedAt) && (!options?.agentId || record.agentId === options.agentId),
    );
    const sort = options?.sort?.find((entry) => entry.key === "updated_at");
    const direction = sort?.direction === "asc" ? 1 : -1;
    list.sort((a, b) =>
      direction * a.updatedAt.localeCompare(b.updatedAt) ||
      direction * a.createdAt.localeCompare(b.createdAt));
    const limit = Math.max(1, Math.min(200, Math.floor(options?.page?.limit ?? 100)));
    const offset = Math.max(0, Number.parseInt(options?.page?.cursor ?? "0", 10) || 0);
    const page = list.slice(offset, offset + limit);
    const nextOffset = offset + page.length;
    const hasMore = nextOffset < list.length;
    return {
      entries: page.map((record) => ({ agent: toBackendAgent(record) })),
      pageInfo: { hasMore, nextCursor: hasMore ? String(nextOffset) : null },
    };
  }

  async fetchAgent(agentId: string): Promise<{ agent: BackendAgent } | null> {
    const record = this.records.get(agentId);
    if (!record) return null;
    if (!record.archivedAt) {
      try {
        const session = await this.provider.fetchSession(record.providerSessionId);
        if (session) {
          if (this.applyProviderSnapshot(record, session)) {
            record.updatedAt = new Date().toISOString();
            this.store.saveRecord(record);
          }
        } else if (this.setStatus(record, "closed")) {
          record.updatedAt = new Date().toISOString();
          this.store.saveRecord(record);
        }
      } catch {
        if (this.setStatus(record, "closed")) {
          record.updatedAt = new Date().toISOString();
          this.store.saveRecord(record);
        }
      }
    }
    return { agent: toBackendAgent(record) };
  }

  async archiveAgent(agentId: string): Promise<void> {
    const record = this.requireRecord(agentId);
    if (record.archivedAt) return;
    this.cancelPendingApprovals(agentId);
    try {
      await this.provider.archiveSession(record.providerSessionId);
    } catch (error) {
      if (record.status !== "closed") throw error;
    }
    record.archivedAt = new Date().toISOString();
    this.touch(record);
  }

  async cancelAgent(agentId: string): Promise<void> {
    const record = this.requireRecord(agentId);
    this.cancelPendingApprovals(agentId);
    await this.provider.cancelSession(record.providerSessionId);
  }

  async renameAgent(agentId: string, title: string): Promise<void> {
    const record = this.requireRecord(agentId);
    if (!this.provider.renameSession) throw new Error("This provider does not support renaming agents.");
    const next = title.trim();
    if (!next) throw new Error("Agent title cannot be empty.");
    await this.provider.renameSession(record.providerSessionId, next);
    if (record.title !== next) {
      record.title = next;
      this.touch(record);
    }
  }

  async setAgentModel(agentId: string, model: string | null): Promise<void> {
    const record = this.requireRecord(agentId);
    if (!this.provider.setSessionModel) throw new Error("This provider does not support changing models.");
    await this.provider.setSessionModel(record.providerSessionId, model);
    if (record.model !== model) {
      record.model = model;
      this.touch(record);
    }
  }

  async setSessionMode(agentId: string, modeId: string): Promise<void> {
    const record = this.requireRecord(agentId);
    if (!this.provider.setSessionMode) throw new Error("This provider does not support session modes.");
    await this.provider.setSessionMode(record.providerSessionId, modeId);
    if (record.modeId !== modeId) {
      record.modeId = modeId;
      this.touch(record);
    }
  }

  async sendAgentMessage(
    agentId: string,
    text: string,
    options?: { messageId?: string; attachments?: BackendAttachment[] },
  ): Promise<void> {
    const record = this.requireRecord(agentId);
    if (record.archivedAt) throw new Error("Agent is archived.");
    await this.provider.sendMessage(record.providerSessionId, text, options);
    if (record.status !== "running") {
      record.status = "running";
      this.touch(record);
    }
  }

  async respondToPermission(
    agentId: string,
    requestId: string,
    response: BackendPermissionResponse,
  ): Promise<void> {
    const pending = this.pendingApprovals.get(requestId);
    if (pending && pending.agentId === agentId) {
      this.pendingApprovals.delete(requestId);
      this.settleApprovalTimeline(agentId);
      pending.resolve(response.behavior === "allow" ? "allow" : "deny");
      return;
    }
    const record = this.requireRecord(agentId);
    await this.provider.respondToPermission(record.providerSessionId, requestId, response);
  }

  async fetchAgentTimeline(agentId: string, options?: FetchAgentTimelineOptions): Promise<BackendAgentTimeline> {
    const record = this.records.get(agentId);
    const timeline = this.timelines.get(agentId);
    if (!record || !timeline) throw new Error(`Agent "${agentId}" was not found.`);
    if (!record.archivedAt && record.status !== "closed") {
      // Asking the provider for its timeline re-emits pending permission
      // requests after a reconnect or daemon restart. Local history stays the
      // source of truth for what we return.
      try {
        await this.provider.fetchSessionTimeline(record.providerSessionId, { direction: "tail", limit: 1 });
      } catch {
        // Provider offline: local history is still served.
      }
    }
    const { entries } = materializeTimeline(timeline.events);
    let selected = options?.beforeSeq !== undefined
      ? entries.filter((entry) => entry.seqEnd < options.beforeSeq!)
      : entries;
    const limit = Math.max(1, Math.min(1000, Math.floor(options?.limit ?? 500)));
    selected = selected.slice(-limit);
    // Pending policy approvals live in memory until answered; re-emit them so
    // a client that reloads or returns to the conversation still shows the card.
    for (const pending of this.pendingApprovals.values()) {
      if (pending.agentId !== agentId) continue;
      notify(this.streamListeners, {
        agentId,
        event: { type: "permission_requested", request: pending.request },
      });
    }
    return {
      agentId,
      agent: toBackendAgent(record),
      epoch: timeline.epoch,
      window: { minSeq: 0, maxSeq: timeline.lastSeq, nextSeq: timeline.nextSeq },
      entries: selected,
    };
  }

  async fetchWorkspaces(): Promise<BackendWorkspacesResult> {
    let providerResult: BackendWorkspacesResult | undefined;
    try {
      providerResult = await this.provider.fetchWorkspaces();
    } catch {
      providerResult = undefined;
    }
    const entries = [...(providerResult?.entries ?? [])];
    const seen = new Set(entries.map((entry) => normalizeCwd(entry.workspaceDirectory)));
    for (const workspace of this.workspaces.values()) {
      if (workspace.archivedAt || seen.has(workspace.cwd)) continue;
      seen.add(workspace.cwd);
      entries.push({
        id: workspace.id,
        title: workspace.name,
        name: workspace.name,
        workspaceDirectory: workspace.cwd,
        rootPath: workspace.cwd,
        displayName: workspace.name,
      });
    }
    return {
      entries,
      pageInfo: providerResult?.pageInfo ?? { hasMore: false, nextCursor: null },
    };
  }

  getProvidersSnapshot(options?: { cwd?: string }): Promise<BackendProvidersSnapshot> {
    return this.provider.getProvidersSnapshot(options);
  }

  listSessionModes(options?: { cwd?: string }): Promise<BackendSessionMode[]> {
    return this.provider.listSessionModes ? this.provider.listSessionModes(options) : Promise.resolve([]);
  }

  listDirectory(cwd: string, path: string): Promise<BackendDirectory> {
    return this.provider.listDirectory(cwd, path);
  }

  readFile(cwd: string, path: string): Promise<BackendFile> {
    return this.provider.readFile(cwd, path);
  }

  async writeTextFile(cwd: string, path: string, text: string): Promise<void> {
    if (!this.provider.writeTextFile) throw new Error("This provider does not support writing text files.");
    await this.provider.writeTextFile(cwd, path, text);
  }

  async createDirectory(cwd: string, path: string): Promise<void> {
    if (!this.provider.createDirectory) throw new Error("This provider does not support creating directories.");
    await this.provider.createDirectory(cwd, path);
  }

  async moveEntry(cwd: string, from: string, to: string): Promise<void> {
    if (!this.provider.moveEntry) throw new Error("This provider does not support moving entries.");
    await this.provider.moveEntry(cwd, from, to);
  }

  async trashEntry(cwd: string, path: string): Promise<void> {
    if (!this.provider.trashEntry) throw new Error("This provider does not support trashing entries.");
    await this.provider.trashEntry(cwd, path);
  }

  getConnectionState(): ConnectionState {
    return this.provider.getConnectionState();
  }

  subscribeConnectionStatus(listener: (state: ConnectionState) => void): () => void {
    return this.provider.subscribeConnectionStatus(listener);
  }

  getServerVersion(): string | null {
    return this.provider.getServerVersion();
  }

  onAgentStream(listener: (message: BackendAgentStreamMessage) => void): () => void {
    this.streamListeners.add(listener);
    return () => this.streamListeners.delete(listener);
  }

  onAgentUpdate(listener: (message: BackendAgentUpdateMessage) => void): () => void {
    this.updateListeners.add(listener);
    return () => this.updateListeners.delete(listener);
  }

  onPermissionRequest(listener: (message: BackendPermissionRequestMessage) => void): () => void {
    this.permissionListeners.add(listener);
    return () => this.permissionListeners.delete(listener);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const agentId of new Set([...this.pendingApprovals.values()].map((pending) => pending.agentId))) {
      this.cancelPendingApprovals(agentId);
    }
    for (const unsubscribe of this.unsubscribers.splice(0)) {
      try {
        unsubscribe();
      } catch {
        // ignore
      }
    }
    this.streamListeners.clear();
    this.updateListeners.clear();
    this.permissionListeners.clear();
    await this.provider.close().catch(() => {});
  }
}
