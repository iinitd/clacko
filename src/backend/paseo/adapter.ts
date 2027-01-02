import { fromByteArray } from "base64-js";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type {
  AgentTimelineItem as PaseoAgentTimelineItem,
  UploadedImage as PaseoUploadedImage,
} from "@getpaseo/protocol/agent-types";
import type {
  BackendAgentStreamMessage,
  BackendAgentUpdateMessage,
  BackendAttachment,
  BackendGitInfo,
  BackendPermissionRequestMessage,
  BackendPermissionResponse,
  ConnectionState,
  CreateAgentOptions,
  FetchAgentsOptions,
  FetchAgentTimelineOptions,
  WriterBackend,
} from "../types";
import { GIT_DONE_MARKER, gitInfoCommand, parseGitInfo } from "../git-info";
import {
  mapAgent,
  mapAgentEntry,
  mapAgentStream,
  mapAgentTimeline,
  mapAgentUpdate,
  mapConnectionState,
  mapDirectory,
  mapFile,
  mapPermissionMessage,
  mapProvidersSnapshot,
  mapWorkspace,
  uploadedImagesForTimelineItem,
} from "./mappers";

const PROVIDER_SNAPSHOT_SETTLE_TIMEOUT_MS = 10_000;

type ProviderSnapshotPayload = Parameters<typeof mapProvidersSnapshot>[0];
type TimelineSubscriptionMessage = Parameters<
  Parameters<DaemonClient["subscribeAgentTimeline"]>[1]
>[0];
type AgentStreamPayload = Extract<TimelineSubscriptionMessage, { type: "agent_stream" }>["payload"];

/**
 * Paseo stores uploaded images under its own home directory, outside the
 * workspace. Its daemon allows reading those folders when the directory itself
 * is the read scope.
 */
function splitUploadPath(path: string): { cwd: string; path: string } | null {
  const normalized = path.replace(/\\/g, "/");
  const slash = normalized.lastIndexOf("/");
  if (slash < 0) return null;
  const name = normalized.slice(slash + 1);
  if (!name) return null;
  return { cwd: normalized.slice(0, slash) || "/", path: name };
}

function normalizeSnapshotCwd(value: string | undefined): string | undefined {
  return value?.trim().replace(/\/+$/, "");
}

function snapshotHasLoadingProvider(entries: readonly { status: string }[]): boolean {
  return entries.some((entry) => entry.status === "loading");
}

/** Private implementation; callers receive only the WriterBackend contract. */
export class PaseoBackend implements WriterBackend {
  readonly kind = "paseo" as const;

  private readonly streamListeners = new Set<(message: BackendAgentStreamMessage) => void>();
  private readonly updateListeners = new Set<(message: BackendAgentUpdateMessage) => void>();
  private readonly permissionListeners = new Set<
    (message: BackendPermissionRequestMessage) => void
  >();
  private activeAgentId: string | null = null;
  private timelineSubscription: ReturnType<DaemonClient["subscribeAgentTimeline"]> | null = null;
  private agentsObservation: ReturnType<DaemonClient["observeAgents"]> | null = null;
  private eventsObservation: ReturnType<DaemonClient["observeEvents"]> | null = null;
  private readonly uploadedImageCache = new Map<string, Promise<string | null>>();
  private streamQueue: Promise<void> = Promise.resolve();

  constructor(private readonly client: DaemonClient) {}

  connect(): Promise<void> {
    return this.client.connect();
  }

  async close(): Promise<void> {
    this.streamListeners.clear();
    this.updateListeners.clear();
    this.permissionListeners.clear();
    this.activeAgentId = null;
    this.timelineSubscription = null;
    this.agentsObservation = null;
    this.eventsObservation = null;
    this.uploadedImageCache.clear();
    this.streamQueue = Promise.resolve();
    await this.client.close();
  }

  setReconnectEnabled(enabled: boolean): void {
    this.client.setReconnectEnabled(enabled);
  }

  onAppForeground(): void {
    // Daemon drops idle sockets after 45s, so a backgrounded app may resume on
    // a dead transport. Check liveness now, or reconnect immediately if already
    // known to be down.
    this.client.ensureConnected({ verify: true });
  }

  getConnectionState(): ConnectionState {
    return mapConnectionState(this.client.getConnectionState());
  }

  subscribeConnectionStatus(listener: (state: ConnectionState) => void): () => void {
    return this.client.subscribeConnectionStatus((state) => listener(mapConnectionState(state)));
  }

  getLastServerInfoMessage(): { version: string | null } | null {
    const info = this.client.getLastServerInfoMessage();
    return info ? { version: info.version } : null;
  }

  async fetchWorkspaces() {
    const result = await this.client.fetchWorkspaces();
    return {
      entries: result.entries.map(mapWorkspace),
      pageInfo: { hasMore: result.pageInfo.hasMore, nextCursor: result.pageInfo.nextCursor },
    };
  }

  async fetchAgents(options?: FetchAgentsOptions) {
    const result = await this.client.fetchAgents(options ? {
      scope: options.scope,
      filter: options.filter ? { includeArchived: options.filter.includeArchived } : undefined,
      sort: options.sort?.map((sort) => ({ key: sort.key, direction: sort.direction })),
      page: options.page ? { limit: options.page.limit, cursor: options.page.cursor } : undefined,
    } : undefined);
    return {
      entries: result.entries.map(mapAgentEntry),
      pageInfo: { hasMore: result.pageInfo.hasMore, nextCursor: result.pageInfo.nextCursor },
    };
  }

  async fetchAgent(agentId: string) {
    const result = await this.client.fetchAgent(agentId);
    return result ? { agent: mapAgent(result.agent) } : null;
  }

  async createAgent(options: CreateAgentOptions) {
    return mapAgent(await this.client.createAgent({
      provider: options.provider,
      cwd: options.cwd,
      model: options.model,
      workspaceId: options.workspaceId,
    }));
  }

  async archiveAgent(agentId: string): Promise<void> {
    await this.client.archiveAgent(agentId);
  }

  cancelAgent(agentId: string): Promise<void> {
    return this.client.cancelAgent(agentId);
  }

  setAgentModel(agentId: string, model: string | null): Promise<void> {
    return this.client.setAgentModel(agentId, model);
  }

  async sendAgentMessage(
    agentId: string,
    text: string,
    options?: { messageId?: string; attachments?: BackendAttachment[] },
  ): Promise<void> {
    const images = options?.attachments?.map((attachment) => ({
      data: attachment.base64,
      mimeType: attachment.mime,
    }));
    await this.client.sendAgentMessage(agentId, text, {
      ...(options?.messageId ? { messageId: options.messageId } : {}),
      ...(images && images.length > 0 ? { images } : {}),
    });
  }

  async fetchAgentTimeline(agentId: string, options?: FetchAgentTimelineOptions) {
    const timeline = await this.client.fetchAgentTimeline(agentId, options ? {
      direction: options.direction,
      projection: options.projection,
      limit: options.limit,
    } : undefined);
    const imagesByEntry = await Promise.all(
      timeline.entries.map((entry) => this.resolveTimelineImages(entry.item)),
    );
    return mapAgentTimeline(timeline, imagesByEntry);
  }

  /**
   * Daemon 0.22+ only streams timelines to explicitly subscribed agents, so
   * bind the live timeline of the session that is currently on screen.
   */
  setActiveAgent(agentId: string | null): void {
    if (agentId === this.activeAgentId && (agentId === null || this.timelineSubscription)) {
      return;
    }
    const previous = this.timelineSubscription;
    this.timelineSubscription = null;
    if (previous) void previous.release().catch(() => {});
    this.activeAgentId = agentId;
    if (!agentId) return;
    this.timelineSubscription = this.client.subscribeAgentTimeline(agentId, (message) => {
      if (this.activeAgentId !== agentId) return;
      this.handleTimelineMessage(agentId, message);
    });
    void this.timelineSubscription.ready.catch(() => {
      // Establishment failures also arrive as agent.timeline.error.
    });
  }

  private handleTimelineMessage(
    agentId: string,
    message: Parameters<Parameters<DaemonClient["subscribeAgentTimeline"]>[1]>[0],
  ): void {
    switch (message.type) {
      case "agent_stream": {
        const payload = message.payload;
        if (payload.agentId !== agentId) return;
        this.enqueueAgentStream(agentId, payload);
        return;
      }
      case "agent.timeline.replacement":
      case "agent.timeline.rewind":
        this.emitTimelineInvalidated(agentId);
        return;
      case "agent.timeline.subscription_restored":
        // Live events may have been missed while disconnected; replay history.
        this.emitTimelineInvalidated(agentId);
        return;
      case "agent.timeline.error":
        if (this.activeAgentId === agentId) this.timelineSubscription = null;
        this.emitTimelineInvalidated(agentId);
        return;
    }
  }

  private enqueueAgentStream(agentId: string, payload: AgentStreamPayload): void {
    const deliver = async () => {
      if (this.activeAgentId !== agentId) return;
      const images =
        payload.event.type === "timeline"
          ? await this.resolveTimelineImages(payload.event.item)
          : undefined;
      if (this.activeAgentId !== agentId) return;
      const mapped = mapAgentStream({
        type: "agent_stream",
        agentId: payload.agentId,
        event: payload.event,
        timestamp: payload.timestamp,
        ...(typeof payload.seq === "number" ? { seq: payload.seq } : {}),
        ...(typeof payload.epoch === "string" ? { epoch: payload.epoch } : {}),
      }, images);
      for (const listener of this.streamListeners) listener(mapped);
    };
    // Keep event order when a user_message has to load its uploaded images
    // before the rest of the turn streams in.
    this.streamQueue = this.streamQueue.then(deliver, deliver).catch(() => {});
  }

  private async resolveTimelineImages(item: PaseoAgentTimelineItem): Promise<string[] | undefined> {
    const uploaded = uploadedImagesForTimelineItem(item);
    if (uploaded.length === 0) return undefined;
    const resolved = await Promise.all(uploaded.map((image) => this.resolveUploadedImage(image)));
    const images = resolved.filter((uri): uri is string => Boolean(uri));
    return images.length > 0 ? images : undefined;
  }

  private resolveUploadedImage(image: PaseoUploadedImage): Promise<string | null> {
    const cached = this.uploadedImageCache.get(image.path);
    if (cached) return cached;
    const pending = (async () => {
      const target = splitUploadPath(image.path);
      if (!target) return null;
      try {
        const file = await this.client.readFile(target.cwd, target.path);
        if (file.bytes.length === 0) return null;
        // The upload record carries the real image mime; the readFile mime is
        // guessed from the file name, which Paseo keeps from the original pick.
        const mime = image.mimeType.toLowerCase().startsWith("image/")
          ? image.mimeType
          : file.mime;
        if (!mime.toLowerCase().startsWith("image/")) return null;
        return `data:${mime};base64,${fromByteArray(file.bytes)}`;
      } catch {
        return null;
      }
    })();
    this.uploadedImageCache.set(image.path, pending);
    void pending.then((uri) => {
      if (!uri && this.uploadedImageCache.get(image.path) === pending) {
        this.uploadedImageCache.delete(image.path);
      }
    });
    return pending;
  }

  private emitTimelineInvalidated(agentId: string): void {
    for (const listener of this.streamListeners) {
      listener({ agentId, event: { type: "timeline_invalidated" } });
    }
  }

  private ensureAgentsObservation(): void {
    if (this.agentsObservation) return;
    const observation = this.client.observeAgents({
      scope: "active",
      filter: { includeArchived: false },
      sort: [{ key: "updated_at", direction: "desc" }],
    });
    this.agentsObservation = observation;
    observation.subscribe({
      snapshot: () => {},
      update: (message) => {
        if (message.type !== "agent_update") return;
        const mapped = mapAgentUpdate({
          type: "agent_update",
          agentId:
            message.payload.kind === "upsert"
              ? message.payload.agent.id
              : message.payload.agentId,
          payload: message.payload,
        });
        if (!mapped) return;
        for (const listener of this.updateListeners) listener(mapped);
      },
      error: () => {
        if (this.agentsObservation === observation) this.agentsObservation = null;
      },
    });
    void observation.ready.catch(() => {
      if (this.agentsObservation === observation) this.agentsObservation = null;
    });
  }

  private ensureEventsObservation(): void {
    if (this.eventsObservation) return;
    const observation = this.client.observeEvents(["agent_permission_request"]);
    this.eventsObservation = observation;
    observation.subscribe({
      snapshot: () => {},
      update: (message) => {
        if (message.type !== "agent_permission_request") return;
        const mapped = mapPermissionMessage({
          type: "agent_permission_request",
          agentId: message.payload.agentId,
          request: message.payload.request,
        });
        for (const listener of this.permissionListeners) listener(mapped);
      },
      error: () => {
        if (this.eventsObservation === observation) this.eventsObservation = null;
      },
    });
    void observation.ready.catch(() => {
      if (this.eventsObservation === observation) this.eventsObservation = null;
    });
  }

  async listDirectory(cwd: string, path: string) {
    return mapDirectory(await this.client.listDirectory(cwd, path));
  }

  async readFile(cwd: string, path: string) {
    return mapFile(await this.client.readFile(cwd, path));
  }

  async getGitInfo(cwd: string): Promise<BackendGitInfo | null> {
    // Paseo's daemon has no git RPC; run the status/log command in a short-lived
    // daemon terminal and capture its output.
    const created = await this.client.createTerminal(cwd, "clacko-git", undefined, {
      command: "/bin/sh",
      args: ["-c", `${gitInfoCommand()}; sleep 2`],
      size: { rows: 40, cols: 240 },
    });
    const terminalId = created.terminal?.id;
    if (!terminalId) {
      throw new Error(created.error ?? "Paseo could not start a terminal.");
    }
    try {
      let output = "";
      const deadline = Date.now() + 6000;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 150));
        try {
          const captured = await this.client.captureTerminal(terminalId, { stripAnsi: true });
          const lines = Array.isArray(captured.lines) ? captured.lines : [];
          output = lines.join("\n");
          if (output.includes(GIT_DONE_MARKER)) break;
        } catch {
          // The command may have exited before capture; retry until deadline.
        }
      }
      if (!output.trim()) return null;
      return parseGitInfo(output);
    } finally {
      await this.client.killTerminal(terminalId).catch(() => {});
    }
  }

  private requireServerFeature(
    feature: "fsEntryOps" | "fileByteWrites",
    action: string,
  ): void {
    const enabled = this.client.getLastServerInfoMessage()?.features?.[feature];
    if (enabled !== true) {
      throw new Error(
        `This Paseo daemon does not support ${action}. Update the Paseo daemon and try again.`,
      );
    }
  }

  private splitEntryPath(path: string): { parentPath: string; name: string } {
    const parts = path
      .replace(/\\/g, "/")
      .split("/")
      .filter((part) => part.length > 0 && part !== ".");
    if (parts.some((part) => part === "..")) {
      throw new Error("Paseo paths must stay inside the workspace.");
    }
    const name = parts.pop();
    if (!name) throw new Error("A folder or file name is required.");
    return { parentPath: parts.join("/"), name };
  }

  async createDirectory(cwd: string, path: string): Promise<void> {
    this.requireServerFeature("fsEntryOps", "creating folders");
    const { parentPath, name } = this.splitEntryPath(path);
    const result = await this.client.createFileEntry({
      cwd,
      parentPath,
      name,
      kind: "directory",
    });
    if (!result.success) {
      throw new Error(result.error ?? `Could not create folder "${name}".`);
    }
  }

  async writeBinaryFile(cwd: string, path: string, bytes: Uint8Array): Promise<void> {
    this.requireServerFeature("fsEntryOps", "importing files");
    this.requireServerFeature("fileByteWrites", "importing binary files");
    const { parentPath, name } = this.splitEntryPath(path);
    const relativePath = parentPath ? `${parentPath}/${name}` : name;
    let modifiedAt: string | undefined;

    const created = await this.client.createFileEntry({
      cwd,
      parentPath,
      name,
      kind: "file",
    });
    if (created.success) {
      const listing = await this.client.listDirectory(cwd, parentPath);
      modifiedAt = listing.entries.find((entry) => entry.name === name)?.modifiedAt;
    } else {
      // The file may already exist: importing overwrites it, matching the
      // Local and OpenCode backends, while a folder with that name is rejected.
      const listing = await this.client.listDirectory(cwd, parentPath);
      const existing = listing.entries.find((entry) => entry.name === name);
      if (!existing) {
        throw new Error(created.error ?? `Could not create file "${name}".`);
      }
      if (existing.kind === "directory") {
        throw new Error(`A folder named "${name}" already exists.`);
      }
      modifiedAt = existing.modifiedAt;
    }
    if (!modifiedAt) {
      throw new Error(`Could not read "${name}" after creating it.`);
    }

    const content = fromByteArray(bytes);
    let written = await this.client.writeFile({
      cwd,
      path: relativePath,
      content,
      contentEncoding: "base64",
      expectedModifiedAt: modifiedAt,
    });
    // The listing's timestamp can be a millisecond off from the version the
    // write endpoint compares against; retry once with the version it reports.
    if (written.status === "conflict" && written.version.status === "ready") {
      written = await this.client.writeFile({
        cwd,
        path: relativePath,
        content,
        contentEncoding: "base64",
        expectedModifiedAt: written.version.modifiedAt,
        ...(written.version.revision ? { expectedRevision: written.version.revision } : {}),
      });
    }
    if (written.status === "conflict") {
      throw new Error(`"${name}" changed while it was being imported. Try again.`);
    }
    if (written.status === "error") {
      throw new Error(written.error);
    }
  }

  async getProvidersSnapshot(options?: { cwd?: string }) {
    const cwd = options?.cwd;
    let latest: ProviderSnapshotPayload | null = null;
    let finish: ((snapshot: ProviderSnapshotPayload) => void) | null = null;
    // A brand-new workspace directory first answers with every enabled provider
    // still loading; the daemon pushes the settled snapshot as a
    // providers_snapshot_update a moment later. Listen before reading so an
    // update that lands while the response is in flight cannot be missed.
    const observation = this.client.observeEvents(["providers_snapshot_update"]);
    const stopListening = observation.subscribe({
      snapshot: () => {},
      update: (message) => {
        if (message.type !== "providers_snapshot_update") return;
        if (normalizeSnapshotCwd(message.payload.cwd) !== normalizeSnapshotCwd(cwd)) return;
        const next: ProviderSnapshotPayload = {
          entries: message.payload.entries,
          generatedAt: message.payload.generatedAt,
          requestId: "",
        };
        latest = next;
        if (!snapshotHasLoadingProvider(next.entries)) finish?.(next);
      },
    });
    try {
      // Wait for the server-side event subscription before reading: an update
      // pushed while the subscription is still being registered would be lost
      // and leave a loading snapshot waiting for the full settle timeout.
      try {
        await observation.ready;
      } catch {
        // Still try a one-shot snapshot below.
      }
      const initial = await this.client.getProvidersSnapshot(cwd ? { cwd } : undefined);
      if (!snapshotHasLoadingProvider(initial.entries)) return mapProvidersSnapshot(initial);
      const settled = await new Promise<ProviderSnapshotPayload | null>((resolve) => {
        let timer: ReturnType<typeof setTimeout> | null = null;
        finish = (snapshot) => {
          if (timer) clearTimeout(timer);
          timer = null;
          finish = null;
          resolve(snapshot);
        };
        timer = setTimeout(() => {
          timer = null;
          finish = null;
          resolve(latest as ProviderSnapshotPayload | null);
        }, PROVIDER_SNAPSHOT_SETTLE_TIMEOUT_MS);
        const current = latest as ProviderSnapshotPayload | null;
        if (current && !snapshotHasLoadingProvider(current.entries)) finish(current);
      });
      return mapProvidersSnapshot(settled ?? (latest as ProviderSnapshotPayload | null) ?? initial);
    } finally {
      stopListening();
      void observation.release().catch(() => {});
    }
  }

  respondToPermission(agentId: string, requestId: string, response: BackendPermissionResponse): Promise<void> {
    return this.client.respondToPermission(agentId, requestId, {
      behavior: response.behavior,
      selectedActionId: response.selectedActionId,
      ...(response.behavior === "allow" && response.answers
        ? { updatedInput: { answers: response.answers } }
        : {}),
    });
  }

  onAgentStream(listener: (message: BackendAgentStreamMessage) => void): () => void {
    this.streamListeners.add(listener);
    return () => {
      this.streamListeners.delete(listener);
    };
  }

  onAgentUpdate(listener: (message: BackendAgentUpdateMessage) => void): () => void {
    this.updateListeners.add(listener);
    this.ensureAgentsObservation();
    return () => {
      this.updateListeners.delete(listener);
    };
  }

  onPermissionRequest(listener: (message: BackendPermissionRequestMessage) => void): () => void {
    this.permissionListeners.add(listener);
    this.ensureEventsObservation();
    return () => {
      this.permissionListeners.delete(listener);
    };
  }
}
