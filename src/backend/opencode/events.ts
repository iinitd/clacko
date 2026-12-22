import type {
  BackendAgentStreamMessage,
  BackendAttachment,
  BackendAgentTimeline,
  BackendAgentUpdateMessage,
  BackendPermissionRequest,
  BackendPermissionRequestMessage,
  BackendStreamEvent,
  BackendTimelineEntry,
  BackendTimelineItem,
  FetchAgentTimelineOptions,
} from "../types";
import { mapSessionMessage, usageFromSession, usageFromStep } from "./map";
import type { OpenCodeSessions } from "./sessions";
import type { OpenCodeTransport } from "./transport";
import { asBoolean, asNumber, asRecord, asString } from "./wire";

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

function uniqueId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** A message id in the shape the OpenCode server stores for prompts. */
export function openCodeMessageId(): string {
  return `msg_clacko_${uniqueId().replace(/-/g, "")}`;
}

interface Journal {
  epoch: string;
  seq: number;
  tools: Map<string, string>;
  reasoningSeen: Set<string>;
}

/** Maps the OpenCode event bus onto the writer's per-conversation stream contract. */
export class OpenCodeEvents {
  private readonly journals = new Map<string, Journal>();
  private readonly streamListeners = new Set<Listener<BackendAgentStreamMessage>>();
  private readonly updateListeners = new Set<Listener<BackendAgentUpdateMessage>>();
  private readonly permissionListeners = new Set<Listener<BackendPermissionRequestMessage>>();
  private readonly permissions = new Map<string, string>();
  // The request that was last shown for a permission. Fetching pending requests
  // again after a reconnect has to re-emit the same card, not just remember
  // that the server is still waiting.
  private readonly permissionRequests = new Map<string, BackendPermissionRequest>();
  // OpenCode asks questions with forms, not permissions: a title plus fields.
  // A form is walked one field at a time, so the map is keyed by the request id
  // of the field currently being asked.
  private readonly forms = new Map<
    string,
    {
      formID: string;
      sessionID: string;
      title: string;
      fields: Array<Record<string, unknown>>;
      index: number;
      answers: Record<string, unknown>;
      request?: BackendPermissionRequest;
    }
  >();
  private readonly stopEvents: () => void;
  private readonly stopStatus: () => void;
  private closed = false;
  private hadConnected = false;

  constructor(
    private readonly transport: OpenCodeTransport,
    private readonly sessions: OpenCodeSessions,
  ) {
    this.stopEvents = transport.onEvent((event) => this.receive(event));
    this.stopStatus = transport.subscribeConnectionStatus((state) => {
      if (state.status === "connected") {
        if (this.hadConnected) {
          // Events can be lost while the stream is down. Ask every open
          // conversation to reconcile from authoritative message history.
          for (const id of this.journals.keys()) this.invalidate(id);
        }
        this.hadConnected = true;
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
      journal = { epoch: `opencode-${uniqueId()}`, seq: 0, tools: new Map(), reasoningSeen: new Set() };
      this.journals.set(id, journal);
    }
    return journal;
  }

  publishAgent(id: string): void {
    const agent = this.sessions.getAgent(id);
    if (agent) notify(this.updateListeners, { agentId: id, agent });
  }

  reportError(id: string, error: unknown): void {
    const message = error instanceof Error && error.message
      ? error.message
      : "OpenCode request failed.";
    this.emit(id, { type: "timeline", item: { type: "error", message } });
    this.status(id, "error");
    this.emit(id, { type: "turn_failed" });
  }

  private journal(id: string): Journal {
    return this.track(id);
  }

  private emit(id: string, event: BackendStreamEvent): void {
    const journal = this.journal(id);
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

  async sendMessage(
    id: string,
    text: string,
    clientMessageId?: string,
    attachments?: BackendAttachment[],
  ): Promise<void> {
    const journal = this.track(id);
    // The server stores the id the prompt carries, so a caller-supplied id is
    // also the history id. Reusing it keeps one key across the optimistic row,
    // the live echo and a later fetch.
    const serverId = clientMessageId ?? openCodeMessageId();
    // OpenCode reads attachments as data URIs; the inline source keeps the bytes
    // in the request instead of pointing at a path the server cannot see.
    const files = attachments?.map((attachment) => ({
      uri: `data:${attachment.mime};base64,${attachment.base64}`,
      name: attachment.name,
      source: { type: "inline" as const },
    }));
    await this.transport.requestJson(`/api/session/${encodeURIComponent(id)}/prompt`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: serverId,
        text,
        ...(files && files.length > 0 ? { files } : {}),
      }),
    });
    const messageId = serverId;
    this.status(id, "running");
    this.emit(id, {
      type: "timeline",
      item: {
        type: "user_message",
        text,
        messageId,
        ...(files && files.length > 0 ? { images: files.map((file) => file.uri) } : {}),
      },
    });
    journal.tools.clear();
    journal.reasoningSeen.clear();
  }

  private receive(event: Record<string, unknown>): void {
    if (this.closed) return;
    const type = asString(event.type);
    if (!type) return;

    const data = asRecord(event.data);
    if (type === "permission.asked") {
      this.ask(data);
      return;
    }
    if (type === "form.created") {
      this.form(asRecord(data.form));
      return;
    }
    if (type === "form.replied" || type === "form.cancelled") {
      const id = asString(data.id);
      const sessionID = asString(data.sessionID);
      if (!id) return;
      // Keys carry the field index, so drop every step of this form.
      for (const [key, state] of this.forms) {
        if (state.formID === id) this.forms.delete(key);
      }
      if (sessionID) this.emit(sessionID, { type: "permission_resolved" });
      return;
    }
    if (type === "permission.replied") {
      const id = asString(data.id) ?? asString(asRecord(data.request).id);
      if (!id) return;
      const sessionID = this.permissions.get(id);
      if (sessionID && this.permissions.delete(id)) this.emit(sessionID, { type: "permission_resolved" });
      return;
    }

    const sessionID = asString(data.sessionID) ?? asString(asRecord(data.info).sessionID);
    if (!sessionID || !type.startsWith("session.")) return;

    if (type === "session.created" || type === "session.renamed" ||
      type === "session.archived" || type === "session.unarchived" ||
      type === "session.model.selected" || type === "session.agent.selected" ||
      type === "session.metadata.updated") {
      void this.refreshAgent(sessionID);
      return;
    }

    const assistantMessageID = asString(data.assistantMessageID) ?? "assistant";
    const ordinal = asNumber(data.ordinal) ?? 0;

    switch (type) {
      case "session.execution.started":
        this.status(sessionID, "running");
        this.emit(sessionID, { type: "turn_started" });
        return;
      case "session.execution.succeeded":
        this.status(sessionID, "idle");
        this.emit(sessionID, { type: "turn_completed" });
        this.invalidate(sessionID);
        // The turn's tokens only become authoritative on the session object.
        void this.refreshUsage(sessionID);
        return;
      case "session.usage.updated": {
        const usage = usageFromSession(data);
        if (usage) this.emit(sessionID, { type: "usage", usage });
        return;
      }
      case "session.step.ended": {
        // One step is one model call, so its tokens describe the context that
        // call filled rather than a session total.
        const usage = usageFromStep(asRecord(data.tokens));
        if (usage) this.emit(sessionID, { type: "usage", usage });
        return;
      }
      case "session.execution.failed": {
        const error = asRecord(data.error);
        const message = asString(error.message) ?? "OpenCode execution failed.";
        this.emit(sessionID, { type: "timeline", item: { type: "error", message } });
        this.status(sessionID, "error");
        this.emit(sessionID, { type: "turn_failed" });
        this.invalidate(sessionID);
        return;
      }
      case "session.execution.interrupted":
        this.status(sessionID, "idle");
        this.emit(sessionID, { type: "turn_canceled" });
        this.invalidate(sessionID);
        return;
      case "session.text.delta": {
        const delta = asString(data.delta);
        if (!delta) return;
        this.emit(sessionID, {
          type: "timeline",
          item: { type: "assistant_message", text: delta, messageId: `${assistantMessageID}:t${ordinal}` },
        });
        return;
      }
      case "session.text.ended": {
        const text = asString(data.text);
        if (text === undefined) return;
        this.emit(sessionID, {
          type: "timeline",
          item: { type: "assistant_message", text, messageId: `${assistantMessageID}:t${ordinal}`, replace: true },
        });
        return;
      }
      case "session.reasoning.delta": {
        const delta = asString(data.delta);
        if (delta) {
          this.journal(sessionID).reasoningSeen.add(`${assistantMessageID}:r${ordinal}`);
          this.emit(sessionID, { type: "timeline", item: { type: "reasoning", text: delta } });
        }
        return;
      }
      case "session.reasoning.ended": {
        // Some providers only send the final reasoning text without deltas.
        const key = `${assistantMessageID}:r${ordinal}`;
        const journal = this.journal(sessionID);
        const text = asString(data.text);
        if (text && !journal.reasoningSeen.has(key)) {
          journal.reasoningSeen.add(key);
          this.emit(sessionID, { type: "timeline", item: { type: "reasoning", text } });
        }
        return;
      }
      case "session.tool.input.started": {
        const callId = asString(data.id);
        const name = asString(data.name) ?? asString(asRecord(data.tool).name) ?? "tool";
        if (callId) this.journal(sessionID).tools.set(callId, name);
        const input = asRecord(data.input ?? data.args ?? data.arguments);
        const command = asString(input.command) ?? asString(input.cmd);
        const detail =
          command ??
          asString(input.filePath) ??
          asString(input.path) ??
          asString(input.pattern) ??
          asString(input.query) ??
          asString(input.url) ??
          asString(input.description);
        this.emit(sessionID, {
          type: "timeline",
          item: {
            type: "tool_call",
            callId,
            name,
            status: "running",
            ...(detail ? { detail } : {}),
            ...(Object.keys(input).length > 0 ? { input } : {}),
          },
        });
        return;
      }
      case "session.tool.called": {
        const callId = asString(data.id);
        const name =
          asString(data.name) ??
          asString(asRecord(data.tool).name) ??
          (callId ? this.journal(sessionID).tools.get(callId) : undefined) ??
          "tool";
        if (callId) this.journal(sessionID).tools.set(callId, name);
        const input = asRecord(data.input ?? data.args ?? data.arguments ?? asRecord(data.tool).input);
        const command = asString(input.command) ?? asString(input.cmd);
        const detail =
          command ??
          asString(input.filePath) ??
          asString(input.path) ??
          asString(input.pattern) ??
          asString(input.query) ??
          asString(input.url) ??
          asString(input.description);
        this.emit(sessionID, {
          type: "timeline",
          item: {
            type: "tool_call",
            callId,
            name,
            status: "running",
            ...(detail ? { detail } : {}),
            ...(Object.keys(input).length > 0 ? { input } : {}),
          },
        });
        return;
      }
      case "session.tool.success":
      case "session.tool.failed": {
        const callId = asString(data.id);
        const name =
          asString(data.name) ??
          (callId ? this.journal(sessionID).tools.get(callId) : undefined) ??
          "tool";
        this.emit(sessionID, {
          type: "timeline",
          item: {
            type: "tool_call",
            callId,
            name,
            status: type === "session.tool.success" ? "completed" : "failed",
          },
        });
        return;
      }
      default:
        // Unknown event types are dropped; a debug line makes a missing one
        // (a question flow, a new tool state) visible instead of silent.
        if (typeof __DEV__ !== "undefined" && __DEV__) {
          console.log("[opencode] unhandled event", type);
        }
        return;
    }
  }

  private async refreshAgent(id: string): Promise<void> {
    try {
      const result = await this.sessions.fetchAgent(id);
      if (result && !this.closed) this.publishAgent(id);
    } catch {
      // A deleted session is reconciled by the catalog refresh.
    }
  }

  private async refreshUsage(id: string): Promise<void> {
    const agent = await this.sessions.refreshUsage(id);
    if (agent && !this.closed) this.publishAgent(id);
  }

  private form(info: Record<string, unknown>): void {
    const id = asString(info.id);
    const sessionID = asString(info.sessionID);
    const title = asString(info.title);
    if (!id || !sessionID || !title) return;

    const fields = (Array.isArray(info.fields) ? info.fields : [])
      .map(asRecord)
      .filter((field) => !asBoolean(field.hidden));
    if (fields.length === 0) return;
    // A live event and a pending-list sync can race on the same form.
    if ([...this.forms.values()].some((state) => state.formID === id)) return;

    this.track(sessionID);
    this.askNext({ formID: id, sessionID, title, fields, index: 0, answers: {} });
  }

  /** A field is asked only when its `when` conditions match the answers so far. */
  private fieldApplies(field: Record<string, unknown>, answers: Record<string, unknown>): boolean {
    const conditions = (Array.isArray(field.when) ? field.when : []).map(asRecord);
    return conditions.every((condition) => {
      const key = asString(condition.key);
      if (!key) return true;
      const actual = answers[key];
      return asString(condition.op) === "neq"
        ? actual !== condition.value
        : actual === condition.value;
    });
  }

  private askNext(state: {
    formID: string;
    sessionID: string;
    title: string;
    fields: Array<Record<string, unknown>>;
    index: number;
    answers: Record<string, unknown>;
    request?: BackendPermissionRequest;
  }): void {
    while (state.index < state.fields.length) {
      if (this.fieldApplies(state.fields[state.index]!, state.answers)) break;
      state.index += 1;
    }
    if (state.index >= state.fields.length) {
      void this.submitForm(state);
      return;
    }

    const field = state.fields[state.index]!;
    const type = asString(field.type) ?? "string";
    const options = (Array.isArray(field.options) ? field.options : []).map(asRecord);
    const custom = asBoolean(field.custom) === true;
    const typed = type === "string" || type === "number" || type === "integer" || type === "external";
    const multiple = type === "multiselect";

    const actions: BackendPermissionRequest["actions"] = options.map((option, index) => ({
      id: `option-${index}`,
      label: asString(option.label) ?? asString(option.value) ?? String(index),
      behavior: "allow",
    }));
    if (type === "boolean") {
      actions.push({ id: "yes", label: "Yes", behavior: "allow" });
      actions.push({ id: "no", label: "No", behavior: "allow" });
    }
    actions.push({ id: "reject", label: "Dismiss", behavior: "deny" });

    const description = [
      asString(field.description),
      // An external field's value comes from a URL; show it so it can be opened.
      type === "external" ? asString(field.url) : undefined,
    ]
      .filter(Boolean)
      .join("\n");

    const requestId = `${state.formID}#${state.index}`;
    this.forms.set(requestId, state);
    const request: BackendPermissionRequest = {
      id: requestId,
      kind: "question",
      title: asString(field.title) || state.title,
      ...(description ? { description } : {}),
      ...(typed && (options.length === 0 || custom)
        ? { input: { kind: type === "number" || type === "integer" ? ("number" as const) : ("text" as const) } }
        : {}),
      actions,
    };
    state.request = request;
    this.emit(state.sessionID, { type: "permission_requested", request });
    notify(this.permissionListeners, { agentId: state.sessionID, request });
  }

  private answerFor(
    field: Record<string, unknown>,
    selectedActionId: string | undefined,
    answer: string | undefined,
  ): unknown {
    const type = asString(field.type) ?? "string";
    if (answer !== undefined) {
      return type === "number" || type === "integer" ? Number(answer) : answer;
    }
    if (type === "boolean") return selectedActionId === "yes";
    const options = (Array.isArray(field.options) ? field.options : []).map(asRecord);
    const match = /^option-(\d+)$/.exec(selectedActionId ?? "");
    const option = match ? options[Number(match[1])] : undefined;
    const value = option ? asString(option.value) ?? asString(option.label) ?? "" : "";
    return type === "multiselect" ? [value] : value;
  }

  private async submitForm(state: {
    formID: string;
    sessionID: string;
    answers: Record<string, unknown>;
  }): Promise<void> {
    try {
      await this.transport.requestJson(
        `/api/session/${encodeURIComponent(state.sessionID)}/form/${encodeURIComponent(state.formID)}/reply`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ answer: state.answers }),
        },
      );
    } catch (error) {
      // The form may have expired; the agent moves on either way, but the
      // reason is worth seeing while this is new.
      if (typeof __DEV__ !== "undefined" && __DEV__) {
        console.log("[opencode] form reply failed", String(error));
      }
    }
    this.emit(state.sessionID, { type: "permission_resolved" });
  }

  private ask(data: Record<string, unknown>): void {
    const request = asRecord(data.request ?? data);
    const id = asString(request.id);
    const sessionID = asString(request.sessionID) ?? asString(data.sessionID);
    if (!id || !sessionID || this.permissions.has(id)) return;
    const action = asString(request.action) ?? asString(request.permission);
    const resources = (Array.isArray(request.resources) ? request.resources : [])
      .map((entry) => asString(entry))
      .filter((entry): entry is string => Boolean(entry));
    const permission: BackendPermissionRequest = {
      id,
      kind: "tool",
      ...(action ? { name: action } : {}),
      title: asString(request.message) ?? asString(request.title) ?? action ?? "Permission required",
      ...(resources.length > 0 ? { description: resources.join(", ") } : {}),
      actions: [
        { id: "once", label: "Allow", behavior: "allow" },
        { id: "reject", label: "Deny", behavior: "deny" },
      ],
    };
    this.permissions.set(id, sessionID);
    this.permissionRequests.set(id, permission);
    this.track(sessionID);
    this.emit(sessionID, { type: "permission_requested", request: permission });
    notify(this.permissionListeners, { agentId: sessionID, request: permission });
  }

  async respondToPermission(
    id: string,
    requestId: string,
    decision: "once" | "reject",
    selectedActionId?: string,
    answer?: string,
  ): Promise<void> {
    const form = this.forms.get(requestId);
    if (form) {
      this.forms.delete(requestId);
      if (decision === "reject") {
        await this.transport.requestJson(
          `/api/session/${encodeURIComponent(form.sessionID)}/form/${encodeURIComponent(form.formID)}`,
          { method: "DELETE" },
        ).catch(() => {});
        this.emit(form.sessionID, { type: "permission_resolved" });
        return;
      }
      const field = form.fields[form.index] ?? {};
      const key = asString(field.key) ?? `field-${form.index}`;
      const answerValue = this.answerFor(field, selectedActionId, answer);
      form.answers[key] = answerValue;
      // The card disappears as soon as it is answered; echo the choice into
      // the transcript so the reader can see what was sent.
      const actionLabel = form.request?.actions?.find((action) => action.id === selectedActionId)?.label;
      const echoed = answer !== undefined
        ? answer.trim()
        : (actionLabel ?? (Array.isArray(answerValue) ? answerValue.join(", ") : String(answerValue ?? ""))).trim();
      if (echoed) {
        this.emit(form.sessionID, {
          type: "timeline",
          item: { type: "user_message", text: echoed, questionAnswer: true },
        });
      }
      form.index += 1;
      // The next question takes the card's place; the form is only sent once
      // every applicable field has an answer.
      this.askNext(form);
      return;
    }

    const sessionID = this.permissions.get(requestId);
    if (!sessionID || sessionID !== id) {
      throw new Error("This OpenCode permission request is no longer pending for this conversation.");
    }
    await this.transport.requestJson(
      `/api/session/${encodeURIComponent(id)}/permission/${encodeURIComponent(requestId)}/reply`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision }),
      },
    );
    this.permissionRequests.delete(requestId);
    if (this.permissions.delete(requestId)) this.emit(id, { type: "permission_resolved" });
  }

  /**
   * A question or permission can be raised while the app is backgrounded, on
   * another connection, or while the event stream is reconnecting. History
   * catch-up restores the transcript but not the pending form, so the tool row
   * stays "running" with nothing to answer. Ask the server what it is still
   * waiting on whenever a timeline is restored.
   */
  private async syncPending(sessionID: string): Promise<void> {
    const origin = `/api/session/${encodeURIComponent(sessionID)}`;
    const [forms, permissions] = await Promise.all([
      this.transport.requestJson<Record<string, unknown>>(`${origin}/form`).catch(() => null),
      this.transport.requestJson<Record<string, unknown>>(`${origin}/permission`).catch(() => null),
    ]);

    const formList = asRecord(forms).data;
    if (Array.isArray(formList)) {
      for (const entry of formList) {
        const info = asRecord(entry);
        const id = asString(info.id);
        if (!id) continue;
        const existing = [...this.forms.values()].find((state) => state.formID === id);
        if (existing?.request) {
          this.emit(existing.sessionID, { type: "permission_requested", request: existing.request });
          notify(this.permissionListeners, { agentId: existing.sessionID, request: existing.request });
          continue;
        }
        this.form(info);
      }
    }

    const permissionList = asRecord(permissions).data;
    if (Array.isArray(permissionList)) {
      for (const entry of permissionList) {
        const info = asRecord(entry);
        const id = asString(info.id);
        if (!id) continue;
        const existing = this.permissionRequests.get(id);
        const owner = this.permissions.get(id) ?? sessionID;
        if (existing) {
          this.emit(owner, { type: "permission_requested", request: existing });
          notify(this.permissionListeners, { agentId: owner, request: existing });
          continue;
        }
        this.ask(info);
      }
    }
  }

  async fetchTimeline(id: string, options?: FetchAgentTimelineOptions): Promise<BackendAgentTimeline> {
    await this.sessions.ensureAgent(id);
    const journal = this.track(id);
    const limit = Math.max(1, Math.min(1000, options?.limit ?? 500));
    // Everything emitted after this point is replayed by the writer on top of
    // the snapshot, so the snapshot itself must not also contain assistant
    // messages that were still in flight when capture began.
    const captureSeq = journal.seq;
    let rows: unknown[] = [];
    // History must not claim coverage of events that arrived while it was being
    // read. Re-read once (twice at most) until the live sequence is stable.
    for (let attempt = 0; ; attempt++) {
      const seqBefore = journal.seq;
      rows = await this.sessions.fetchMessages(id, limit);
      if (journal.seq === seqBefore || attempt >= 2) break;
    }
    // Only a message that is still being written has nothing to offer: it has
    // no completion time yet, and the live events will finish it. A completed
    // message is fully persisted and belongs in the snapshot. Dropping the ones
    // that finished just after the fetch began used to lose the final reply
    // whenever a catch-up landed at the end of a turn.
    rows = rows.filter((row) => {
      const message = asRecord(row);
      if (asString(message.type) !== "assistant") return true;
      return asNumber(asRecord(message.time).completed) !== undefined;
    });
    const entries: BackendTimelineEntry[] = [];
    for (const row of rows) {
      for (const part of mapSessionMessage(row)) {
        entries.push({
          item: part.item,
          timestamp: part.timestamp,
          seqStart: 0,
          seqEnd: 0,
          sourceSeqRanges: [],
        });
      }
    }
    await this.syncPending(id);
    const agent = this.sessions.getAgent(id);
    const maxSeq = captureSeq;
    return {
      agentId: id,
      agent,
      epoch: journal.epoch,
      window: { minSeq: 0, maxSeq, nextSeq: maxSeq + 1 },
      entries: entries.slice(-limit),
    };
  }

  async cancel(id: string): Promise<void> {
    await this.sessions.ensureAgent(id);
    await this.transport.requestJson(`/api/session/${encodeURIComponent(id)}/interrupt`, { method: "POST" });
  }

  close(): void {
    this.closed = true;
    this.stopEvents();
    this.stopStatus();
    this.streamListeners.clear();
    this.updateListeners.clear();
    this.permissionListeners.clear();
    this.permissions.clear();
    this.journals.clear();
  }
}
