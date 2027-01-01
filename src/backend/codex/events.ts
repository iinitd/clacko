import type {
  BackendAgentStreamMessage,
  BackendAgentUpdateMessage,
  BackendAgentTimeline,
  BackendAttachment,
  BackendPermissionQuestion,
  BackendPermissionRequest,
  BackendPermissionRequestMessage,
  BackendPermissionResponse,
  BackendStreamEvent,
  BackendTimelineEntry,
  BackendTimelineItem,
  BackendUsage,
  FetchAgentTimelineOptions,
} from "../types";
import { historyFromThread, mapThreadItem, usageFromTokenUsage } from "./map";
import type { CodexSessions } from "./sessions";
import type { CodexTransport } from "./transport";
import { asRecord, asString, CodexRpcError, uniqueId } from "./wire";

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

function uniqueCodexMessageId(): string {
  return `clacko-${uniqueId()}`;
}

interface Journal {
  epoch: string;
  seq: number;
  reasoningSeen: Set<string>;
  lastUsage?: BackendUsage;
}

interface PendingPermission {
  threadId: string;
  method: string;
  params: Record<string, unknown>;
  resolve(value: unknown): void;
  reject(error: Error): void;
}

function linkedText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const entry of content) {
    const record = asRecord(entry);
    if (asString(record.type) === "text" && typeof record.text === "string") {
      parts.push(record.text);
    }
  }
  return parts.join("");
}

function commandTitle(command: string | undefined): string {
  if (!command) return "Run command";
  const firstLine = command.split("\n")[0]?.trim() ?? command;
  return firstLine.length > 100 ? `${firstLine.slice(0, 97)}...` : firstLine;
}

/** Maps Codex app-server notifications and approvals onto the writer stream contract. */
export class CodexEvents {
  private readonly journals = new Map<string, Journal>();
  private readonly activeTurns = new Map<string, string>();
  private readonly pendingPermissions = new Map<string, PendingPermission>();
  private readonly streamListeners = new Set<Listener<BackendAgentStreamMessage>>();
  private readonly updateListeners = new Set<Listener<BackendAgentUpdateMessage>>();
  private readonly permissionListeners = new Set<Listener<BackendPermissionRequestMessage>>();
  private closed = false;
  private hadConnected = false;

  constructor(
    private readonly transport: CodexTransport,
    private readonly sessions: CodexSessions,
  ) {
    transport.onNotification((method, params) => this.handleNotification(method, params));
    transport.setServerRequestHandler((method, params, rpcId) => this.handleServerRequest(method, params, rpcId));
    transport.subscribeConnectionStatus((state) => {
      if (state.status === "connected") {
        if (this.hadConnected && !this.closed) {
          for (const id of [...this.journals.keys()]) this.invalidate(id);
        }
        this.hadConnected = true;
        return;
      }
      if (state.status === "disconnected" || state.status === "disposed") {
        this.activeTurns.clear();
        this.sessions.clearLoaded();
        this.rejectPendingPermissions(new CodexRpcError("DISPOSED", "Codex connection was lost."));
      }
    });
  }

  onAgentStream(listener: Listener<BackendAgentStreamMessage>): () => void {
    return subscribe(this.streamListeners, listener);
  }

  onAgentUpdate(listener: Listener<BackendAgentUpdateMessage>): () => void {
    return subscribe(this.updateListeners, listener);
  }

  onPermissionRequest(listener: Listener<BackendPermissionRequestMessage>): () => void {
    return subscribe(this.permissionListeners, listener);
  }

  track(id: string): Journal {
    let journal = this.journals.get(id);
    if (!journal) {
      journal = { epoch: `codex-${uniqueId()}`, seq: 0, reasoningSeen: new Set() };
      this.journals.set(id, journal);
    }
    return journal;
  }

  publishAgent(id: string): void {
    const agent = this.sessions.getAgent(id);
    if (agent) notify(this.updateListeners, { agentId: id, agent });
  }

  private emit(id: string, event: BackendStreamEvent): void {
    const journal = this.track(id);
    const seq = ++journal.seq;
    notify(this.streamListeners, { agentId: id, event, epoch: journal.epoch, seq });
  }

  private invalidate(id: string): void {
    this.emit(id, { type: "timeline_invalidated" });
  }

  private status(id: string, status: "idle" | "running" | "error"): void {
    const updated = this.sessions.updateStatus(id, status);
    if (updated) this.publishAgent(id);
  }

  private emitTimeline(id: string, item: BackendTimelineItem): void {
    this.emit(id, { type: "timeline", item });
  }

  async sendMessage(
    id: string,
    text: string,
    clientMessageId?: string,
    attachments?: BackendAttachment[],
  ): Promise<void> {
    await this.sessions.ensureAgent(id);
    await this.sessions.ensureLoaded(id);
    const agent = this.sessions.getAgent(id);
    const messageId = clientMessageId ?? uniqueCodexMessageId();
    const input: Array<Record<string, unknown>> = [{ type: "text", text, text_elements: [] }];
    for (const attachment of attachments ?? []) {
      input.push({
        type: "image",
        url: `data:${attachment.mime};base64,${attachment.base64}`,
      });
    }
    const journal = this.track(id);
    const response = asRecord(await this.transport.request("turn/start", {
      threadId: id,
      input,
      clientUserMessageId: messageId,
      ...(agent?.model ? { model: agent.model } : {}),
    }));
    const startedTurnId = asString(asRecord(response.turn).id);
    if (startedTurnId) this.activeTurns.set(id, startedTurnId);
    journal.reasoningSeen.clear();
    this.status(id, "running");
    this.emitTimeline(id, {
      type: "user_message",
      text,
      messageId,
      ...(attachments && attachments.length > 0
        ? { images: attachments.map((file) => `data:${file.mime};base64,${file.base64}`) }
        : {}),
    });
  }

  async cancel(id: string): Promise<void> {
    await this.sessions.ensureAgent(id);
    const turnId = this.activeTurns.get(id);
    if (!turnId) return;
    await this.transport.request("turn/interrupt", { threadId: id, turnId });
  }

  private handleNotification(method: string, params: Record<string, unknown>): void {
    if (this.closed) return;
    if (method === "thread/started") {
      const agent = this.sessions.upsertThread(params.thread);
      if (agent) {
        this.track(agent.id);
        this.publishAgent(agent.id);
      }
      return;
    }
    if (method === "thread/name/updated") {
      const id = asString(params.threadId);
      const name = asString(params.threadName)?.trim();
      if (id && name) {
        this.sessions.updateTitle(id, name);
        this.publishAgent(id);
      }
      return;
    }
    if (method === "thread/status/changed") {
      const id = asString(params.threadId);
      if (!id) return;
      const type = asString(asRecord(params.status).type);
      const next = type === "active" ? "running" : type === "systemError" ? "error" : "idle";
      this.sessions.updateStatus(id, next);
      this.publishAgent(id);
      return;
    }
    if (method === "thread/tokenUsage/updated") {
      const id = asString(params.threadId);
      if (!id) return;
      const usage = usageFromTokenUsage(params.tokenUsage);
      if (usage) {
        this.track(id).lastUsage = usage;
        this.sessions.updateUsage(id, usage);
        this.emit(id, { type: "usage", usage });
      }
      return;
    }
    if (method === "serverRequest/resolved") {
      const requestId = params.requestId;
      if (requestId === undefined || requestId === null) return;
      const key = String(requestId);
      const pending = this.pendingPermissions.get(key);
      if (!pending) return;
      this.pendingPermissions.delete(key);
      try {
        pending.resolve({});
      } catch {
        // Pending entry no longer matters.
      }
      this.emit(pending.threadId, { type: "permission_resolved" });
      return;
    }
    const threadId = asString(params.threadId);
    if (method === "turn/started") {
      const turn = asRecord(params.turn);
      const turnId = asString(turn.id);
      if (!threadId) return;
      if (turnId) this.activeTurns.set(threadId, turnId);
      this.status(threadId, "running");
      this.emit(threadId, { type: "turn_started" });
      return;
    }
    if (method === "turn/completed") {
      if (!threadId) return;
      const turn = asRecord(params.turn);
      const turnId = asString(turn.id);
      if (!turnId || this.activeTurns.get(threadId) === turnId) this.activeTurns.delete(threadId);
      const journal = this.track(threadId);
      const status = asString(turn.status);
      if (status === "completed") {
        this.status(threadId, "idle");
        this.emit(threadId, {
          type: "turn_completed",
          ...(journal.lastUsage ? { usage: journal.lastUsage } : {}),
        });
        this.invalidate(threadId);
        return;
      }
      if (status === "interrupted") {
        this.status(threadId, "idle");
        this.emit(threadId, { type: "turn_canceled" });
        this.invalidate(threadId);
        return;
      }
      const error = asRecord(turn.error);
      const message = asString(error.message) ?? "Codex could not complete this turn.";
      this.emitTimeline(threadId, { type: "error", message });
      this.status(threadId, "idle");
      this.emit(threadId, { type: "turn_failed" });
      this.invalidate(threadId);
      return;
    }
    if (method === "item/agentMessage/delta") {
      const id = asString(params.threadId);
      const itemId = asString(params.itemId);
      const delta = asString(params.delta);
      if (!id || !itemId || !delta) return;
      this.emitTimeline(id, { type: "assistant_message", text: delta, messageId: itemId });
      return;
    }
    if (method === "item/reasoning/summaryTextDelta" || method === "item/reasoning/textDelta") {
      const id = asString(params.threadId);
      const itemId = asString(params.itemId);
      const delta = asString(params.delta);
      if (!id || !itemId || !delta) return;
      this.track(id).reasoningSeen.add(itemId);
      this.emitTimeline(id, { type: "reasoning", text: delta });
      return;
    }
    if (method === "item/started") {
      const id = asString(params.threadId);
      const item = asRecord(params.item);
      const type = asString(item.type);
      if (!id || type === "agentMessage" || type === "reasoning") return;
      const mapped = mapThreadItem(item);
      if (mapped && (mapped.type === "tool_call" || mapped.type === "user_message")) {
        this.emitTimeline(id, mapped);
      }
      return;
    }
    if (method === "item/completed") {
      const id = asString(params.threadId);
      if (!id) return;
      const item = asRecord(params.item);
      const type = asString(item.type);
      const itemId = asString(item.id) ?? "";
      if (type === "agentMessage") {
        const text = asString(item.text) ?? "";
        if (itemId) {
          this.emitTimeline(id, { type: "assistant_message", text, messageId: itemId, replace: true });
        }
        return;
      }
      if (type === "reasoning") {
        const journal = this.track(id);
        if (itemId && journal.reasoningSeen.has(itemId)) {
          journal.reasoningSeen.delete(itemId);
          return;
        }
        const mapped = mapThreadItem(item);
        if (mapped?.type === "reasoning") this.emitTimeline(id, mapped);
        return;
      }
      const mapped = mapThreadItem(item);
      if (mapped) this.emitTimeline(id, mapped);
      return;
    }
    if (method === "item/plan/delta") {
      return;
    }
    if (method === "error") {
      const id = asString(params.threadId);
      const message = asString(params.message) ?? asString(asRecord(params.error).message);
      if (!id || !message) return;
      if (params.willRetry === true) return;
      this.emitTimeline(id, { type: "error", message });
      return;
    }
  }

  private handleServerRequest(
    method: string,
    params: Record<string, unknown>,
    rpcId: number | string,
  ): Promise<unknown> {
    const threadId = asString(params.threadId);
    if (!threadId) {
      throw new CodexRpcError("RPC_ERROR", `Codex request ${method} did not name a thread.`, -32602);
    }
    const key = String(rpcId);
    if (this.pendingPermissions.has(key)) {
      throw new CodexRpcError("RPC_ERROR", "This Codex request is already pending.", -32603);
    }
    let request: BackendPermissionRequest;
    if (method === "item/commandExecution/requestApproval") {
      const command = linkedText(params.command) || asString(params.command);
      const reason = asString(params.reason);
      const cwd = asString(params.cwd);
      request = {
        id: key,
        kind: "tool",
        name: "command",
        title: commandTitle(command),
        description: [command ? `$ ${command}` : undefined, reason, cwd].filter(Boolean).join("\n") || "Run a command on the Codex host.",
        actions: [
          { id: "accept", label: "Allow", behavior: "allow" },
          { id: "decline", label: "Deny", behavior: "deny" },
        ],
      };
    } else if (method === "item/fileChange/requestApproval") {
      const reason = asString(params.reason);
      const grantRoot = asString(params.grantRoot);
      request = {
        id: key,
        kind: "tool",
        name: "apply_patch",
        title: "Apply file changes",
        description: [reason, grantRoot ? `Allow writes under ${grantRoot}` : undefined].filter(Boolean).join("\n") || "Codex wants to apply file changes.",
        actions: [
          { id: "accept", label: "Allow", behavior: "allow" },
          { id: "decline", label: "Deny", behavior: "deny" },
        ],
      };
    } else if (method === "item/tool/requestUserInput" || method === "tool/requestUserInput") {
      const rawQuestions = Array.isArray(params.questions) ? params.questions : [];
      const questions: BackendPermissionQuestion[] = rawQuestions.map((entry, index) => {
        const question = asRecord(entry);
        const options = Array.isArray(question.options) ? question.options.map(asRecord) : [];
        return {
          key: asString(question.id) ?? `question-${index}`,
          header: asString(question.header) ?? `Question ${index + 1}`,
          question: asString(question.question) ?? asString(question.header) ?? "",
          ...(options.length > 0 ? {
            options: options.map((option) => ({
              label: asString(option.label) ?? "",
              ...(asString(option.description) ? { description: asString(option.description) } : {}),
            })),
          } : {}),
          allowOther: question.isOther === true,
          ...(options.length === 0 && question.isSecret === true ? {} : {}),
        };
      });
      request = {
        id: key,
        kind: "question",
        title: questions[0]?.header || "Codex needs your input",
        ...(questions.length > 0 ? { questions } : {}),
        actions: [{ id: "decline", label: "Dismiss", behavior: "deny" }],
      };
    } else {
      throw new CodexRpcError("RPC_ERROR", `Clacko does not support Codex request ${method}.`, -32601);
    }

    this.track(threadId);
    return new Promise<unknown>((resolve, reject) => {
      this.pendingPermissions.set(key, { threadId, method, params, resolve, reject });
      this.emit(threadId, { type: "permission_requested", request });
      notify(this.permissionListeners, { agentId: threadId, request });
    });
  }

  async respondToPermission(
    agentId: string,
    requestId: string,
    response: BackendPermissionResponse,
  ): Promise<void> {
    const pending = this.pendingPermissions.get(requestId);
    if (!pending || pending.threadId !== agentId) {
      throw new Error("This Codex permission request is no longer pending for this conversation.");
    }
    this.pendingPermissions.delete(requestId);
    if (pending.method === "item/tool/requestUserInput" || pending.method === "tool/requestUserInput") {
      const rawQuestions = Array.isArray(pending.params.questions) ? pending.params.questions : [];
      const answers: Record<string, { answers: string[] }> = {};
      if (response.behavior !== "deny") {
        for (const entry of rawQuestions) {
          const question = asRecord(entry);
          const id = asString(question.id);
          if (!id) continue;
          const provided = response.answers?.[id]
            ?? response.answers?.[asString(question.header) ?? ""]
            ?? (response.answer !== undefined ? response.answer : undefined);
          const values = Array.isArray(provided)
            ? provided.map(String)
            : provided !== undefined
              ? [String(provided)]
              : [];
          if (values.length > 0) answers[id] = { answers: values };
        }
      }
      pending.resolve({ answers });
    } else {
      const decision = response.behavior === "allow"
        ? response.selectedActionId === "acceptForSession"
          ? "acceptForSession"
          : "accept"
        : "decline";
      pending.resolve({ decision });
    }
    this.emit(agentId, { type: "permission_resolved" });
  }

  private rejectPendingPermissions(error: Error): void {
    for (const [key, pending] of this.pendingPermissions) {
      this.pendingPermissions.delete(key);
      try {
        pending.reject(error);
      } catch {
        // Already settled.
      }
      this.emit(pending.threadId, { type: "permission_resolved" });
    }
  }

  async fetchTimeline(id: string, options?: FetchAgentTimelineOptions): Promise<BackendAgentTimeline> {
    await this.sessions.ensureAgent(id);
    const journal = this.track(id);
    const captureSeq = journal.seq;
    let thread: Record<string, unknown> = {};
    for (let attempt = 0; ; attempt++) {
      const seqBefore = journal.seq;
      const response = asRecord(await this.transport.request("thread/read", { threadId: id, includeTurns: true }));
      thread = asRecord(response.thread);
      if (journal.seq === seqBefore || attempt >= 2) break;
    }
    const entries: BackendTimelineEntry[] = historyFromThread(thread).map((entry) => ({
      item: entry.item,
      timestamp: entry.timestamp,
      seqStart: 0,
      seqEnd: 0,
      sourceSeqRanges: [],
    }));
    const limit = options?.limit && options.limit > 0 ? Math.floor(options.limit) : entries.length;
    const sliced = entries.length > limit ? entries.slice(-limit) : entries;
    return {
      agentId: id,
      agent: this.sessions.getAgent(id),
      epoch: journal.epoch,
      window: { minSeq: 0, maxSeq: captureSeq, nextSeq: captureSeq + 1 },
      entries: sliced,
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.rejectPendingPermissions(new CodexRpcError("DISPOSED", "Codex backend is closed."));
    this.streamListeners.clear();
    this.updateListeners.clear();
    this.permissionListeners.clear();
    this.journals.clear();
    this.activeTurns.clear();
  }
}

export { uniqueCodexMessageId };
