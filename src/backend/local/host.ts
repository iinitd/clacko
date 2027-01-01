import { tool, zodSchema } from "ai";
import { z } from "zod";
import {
  AgentManager,
  type AdoptAgentMeta,
  type AgentProvider,
  type AgentRecord,
  type BackendAgent,
  type BackendAgentStreamMessage,
  type BackendAgentTimeline,
  type BackendAgentUpdateMessage,
  type BackendAttachment,
  type BackendDirectory,
  type BackendFile,
  type BackendPermissionRequestMessage,
  type BackendPermissionResponse,
  type BackendProvidersSnapshot,
  type BackendSessionMode,
  type BackendTimelineEntry,
  type BackendWorkspacesResult,
  type ConnectionState,
  type CreateAgentOptions,
  type FetchAgentTimelineOptions,
  type FetchAgentsOptions,
  type ProviderSessionContext,
  type ScheduleTarget,
  Scheduler,
  summarizeSchedule,
} from "../../orchestrator/index";
import { ExpoCoreStore } from "./core-store";
import {
  createLocalHarnessBackend,
  type LocalHarnessBackend,
  type LocalHarnessOptions,
} from "./index";
import {
  INITIAL_BOT_NAME,
  ensurePersonalFiles,
  ensureBotFiles,
  migrateLegacyCanvas,
  migrateLegacyDiaryFolio,
  archiveBotFiles,
  loadPersonalPolicy,
  recordPersonalAudit,
  renameBotFolder,
  botFolder,
  validateBotName,
} from "./personal";
import { getRemoteConnectionSnapshot } from "./remote-registry";
import { appWorkspaceRoot } from "../../storage/app-paths";
import type { BackendBot, BackendTimelineItem, WriterBackend } from "../types";

function uniqueMessageId(): string {
  return `local-message-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Adapts the existing local model runner (AI SDK, file tools, memory) into the
 * platform-neutral AgentProvider contract. The core owns identity, workspaces,
 * conversations and timelines; this provider only runs sessions.
 */
class LocalHarnessProvider implements AgentProvider {
  readonly kind = "local";
  private readonly backend: LocalHarnessBackend;
  private readonly bind: (providerSessionId: string, conversationId: string) => void;

  constructor(backend: LocalHarnessBackend, bind: (providerSessionId: string, conversationId: string) => void) {
    this.backend = backend;
    this.bind = bind;
  }

  connect(): Promise<void> {
    return this.backend.connect();
  }

  close(): Promise<void> {
    return this.backend.close();
  }

  setReconnectEnabled(enabled: boolean): void {
    this.backend.setReconnectEnabled(enabled);
  }

  getConnectionState(): ConnectionState {
    return this.backend.getConnectionState();
  }

  subscribeConnectionStatus(listener: (state: ConnectionState) => void): () => void {
    return this.backend.subscribeConnectionStatus(listener);
  }

  getServerVersion(): string | null {
    return this.backend.getLastServerInfoMessage()?.version ?? null;
  }

  async createSession(options: CreateAgentOptions, context?: ProviderSessionContext): Promise<BackendAgent> {
    const session = await this.backend.createAgent({
      ...options,
      ...(context?.kind ? { kind: context.kind } : {}),
    });
    if (context?.agentId) this.bind(session.id, context.agentId);
    return session;
  }

  async fetchSession(sessionId: string): Promise<BackendAgent | null> {
    const result = await this.backend.fetchAgent(sessionId);
    return result?.agent ?? null;
  }

  sendMessage(
    sessionId: string,
    text: string,
    options?: { messageId?: string; attachments?: BackendAttachment[] },
  ): Promise<void> {
    return this.backend.sendAgentMessage(sessionId, text, options);
  }

  cancelSession(sessionId: string): Promise<void> {
    return this.backend.cancelAgent(sessionId);
  }

  archiveSession(sessionId: string): Promise<void> {
    return this.backend.archiveAgent(sessionId);
  }

  async renameSession(sessionId: string, title: string): Promise<void> {
    if (!this.backend.renameAgent) throw new Error("This provider does not support renaming sessions.");
    await this.backend.renameAgent(sessionId, title);
  }

  async setSessionModel(sessionId: string, model: string | null): Promise<void> {
    await this.backend.setAgentModel(sessionId, model);
  }

  async setSessionMode(sessionId: string, modeId: string): Promise<void> {
    if (!this.backend.setSessionMode) throw new Error("This provider does not support session modes.");
    await this.backend.setSessionMode(sessionId, modeId);
  }

  respondToPermission(
    sessionId: string,
    requestId: string,
    response: BackendPermissionResponse,
  ): Promise<void> {
    return this.backend.respondToPermission(sessionId, requestId, response);
  }

  fetchSessionTimeline(sessionId: string, options?: FetchAgentTimelineOptions): Promise<BackendAgentTimeline> {
    return this.backend.fetchAgentTimeline(sessionId, options);
  }

  fetchWorkspaces(): Promise<BackendWorkspacesResult> {
    return this.backend.fetchWorkspaces();
  }

  getProvidersSnapshot(options?: { cwd?: string }): Promise<BackendProvidersSnapshot> {
    return this.backend.getProvidersSnapshot(options);
  }

  async listSessionModes(options?: { cwd?: string }): Promise<BackendSessionMode[]> {
    if (!this.backend.listSessionModes) return [];
    return this.backend.listSessionModes(options);
  }

  listDirectory(cwd: string, path: string): Promise<BackendDirectory> {
    return this.backend.listDirectory(cwd, path);
  }

  readFile(cwd: string, path: string): Promise<BackendFile> {
    return this.backend.readFile(cwd, path);
  }

  async writeTextFile(cwd: string, path: string, text: string): Promise<void> {
    if (!this.backend.writeTextFile) throw new Error("This provider does not support writing text files.");
    await this.backend.writeTextFile(cwd, path, text);
  }

  async createDirectory(cwd: string, path: string): Promise<void> {
    if (!this.backend.createDirectory) throw new Error("This provider does not support creating directories.");
    await this.backend.createDirectory(cwd, path);
  }

  async moveEntry(cwd: string, from: string, to: string): Promise<void> {
    if (!this.backend.moveEntry) throw new Error("This provider does not support moving entries.");
    await this.backend.moveEntry(cwd, from, to);
  }

  async trashEntry(cwd: string, path: string): Promise<void> {
    if (!this.backend.trashEntry) throw new Error("This provider does not support trashing entries.");
    await this.backend.trashEntry(cwd, path);
  }

  onSessionStream(listener: (message: BackendAgentStreamMessage) => void): () => void {
    return this.backend.onAgentStream(listener);
  }

  onSessionUpdate(listener: (message: BackendAgentUpdateMessage) => void): () => void {
    return this.backend.onAgentUpdate(listener);
  }

  onPermissionRequest(listener: (message: BackendPermissionRequestMessage) => void): () => void {
    return this.backend.onPermissionRequest(listener);
  }
}

export interface CoreLocalHostOptions extends LocalHarnessOptions {}

/**
 * App-local host: runs the shared clacko core in-process with no daemon.
 * It presents the same WriterBackend contract to the writer UI while identity,
 * workspace registry, multiple conversations, delegation and timelines live in
 * the core; model execution stays in the existing local harness provider.
 */
export class CoreLocalBackend implements LocalHarnessBackend {
  readonly kind = "local";
  readonly backend: LocalHarnessBackend;
  readonly store: ExpoCoreStore;
  readonly manager: AgentManager;
  readonly scheduler: Scheduler;
  private readonly conversationBySession = new Map<string, string>();
  private readonly remoteNotices = new Map<string, string[]>();
  private readonly flushingRemote = new Set<string>();
  private readonly remoteWatchers = new Set<() => void>();
  private readonly stopRemoteUpdates: () => void;
  private started = false;
  private stopped = false;

  constructor(options: LocalHarnessOptions) {
    this.store = new ExpoCoreStore();
    this.backend = createLocalHarnessBackend({
      providers: options.providers,
      searchApiKey: options.searchApiKey,
      orchestrationTools: (sessionId, kind, authorize) =>
        this.buildOrchestrationTools(sessionId, kind, authorize),
      botFiles: (botId) => this.resolveBotFiles(botId),
    });
    const provider = new LocalHarnessProvider(this.backend, (providerSessionId, conversationId) => {
      this.conversationBySession.set(providerSessionId, conversationId);
    });
    this.manager = new AgentManager({
      provider,
      store: this.store,
      identities: this.store.identities,
      workspaces: this.store.workspaces,
      personalRoot: appWorkspaceRoot(),
      loadPolicy: loadPersonalPolicy,
      recordPolicyAudit: recordPersonalAudit,
      channel: "app",
    });
    // A bot owns one conversation. Scheduled prompts that would open a new
    // personal session are routed to the bot's single conversation instead.
    this.scheduler = new Scheduler({
      store: this.store.schedules,
      runner: {
        createAgent: async (options, meta) => {
          if ((meta?.kind ?? options.kind ?? "personal") === "personal") {
            const botId = options.agentId ?? this.manager.listPersonalAgents()[0]?.id;
            const existing = botId
              ? this.manager.listRecords({ agentId: botId }).find((record) => record.kind === "personal")
              : undefined;
            if (existing) {
              const fetched = await this.manager.fetchAgent(existing.id);
              if (fetched) return fetched.agent;
            }
          }
          return this.manager.createAgent(options, meta);
        },
        sendAgentMessage: (agentId, text, options) =>
          this.manager.sendAgentMessage(agentId, text, options),
      },
    });
    this.stopRemoteUpdates = this.manager.onAgentUpdate(({ agentId, agent }) => {
      if (agent.status !== "running") void this.flushRemoteNotices(agentId);
    });
  }

  private buildOrchestrationTools(
    sessionId: string,
    _kind: "personal" | "workspace",
    authorize: (action: string, detail?: string) => Promise<string | null>,
  ): Record<string, unknown> {
    const conversationId = () => this.conversationBySession.get(sessionId) ?? sessionId;
    return {
      list_remote_connections: tool({
        description:
          "List other backends configured in the app (OpenCode, Paseo, Clacko CLI, etc.) that this local assistant can inspect or send tasks to. Returns connectionId, name, backend kind and live connection status. Use create_remote_session for a new task and send_remote_message only to continue an existing session.",
        inputSchema: zodSchema(z.object({})),
        execute: async () =>
          JSON.stringify({
            connections: this.remoteConnections().map((connection) => ({
              connectionId: connection.id,
              name: connection.name,
              backend: connection.backend,
              mode: connection.mode,
              status: connection.status,
            })),
          }),
      }),
      list_remote_sessions: tool({
        description:
          "List recent sessions on one remote connection, or across all connected remote connections. Use this to inspect sessions or find a specific existing session the user asks to continue or take over. Do not pick an arbitrary existing session for a new request; use create_remote_session for new work.",
        inputSchema: zodSchema(
          z.object({
            connectionId: z
              .string()
              .optional()
              .describe("Connection id from list_remote_connections; omit to list across all connected remotes."),
            limit: z.number().int().min(1).max(50).optional().describe("Maximum sessions to return. Defaults to 20."),
          }),
        ),
        execute: async ({ connectionId, limit }) => {
          const max = Math.max(1, Math.min(50, limit ?? 20));
          let targets;
          if (connectionId) {
            const resolved = this.resolveRemoteConnection(connectionId);
            if (typeof resolved === "string") return resolved;
            targets = [resolved];
          } else {
            targets = this.remoteConnections().filter((connection) => connection.status === "connected");
            if (targets.length === 0) return "No connected remote connections are available.";
          }
          const sessions: Array<Record<string, unknown>> = [];
          const errors: string[] = [];
          for (const connection of targets) {
            try {
              const result = await connection.client.fetchAgents({
                filter: { includeArchived: false },
                sort: [{ key: "updated_at", direction: "desc" }],
                page: { limit: max },
              });
              for (const { agent } of result.entries) {
                if (agent.archivedAt) continue;
                sessions.push({
                  connectionId: connection.id,
                  connection: connection.name,
                  backend: connection.backend,
                  sessionId: agent.id,
                  title: agent.title,
                  status: agent.status,
                  model: agent.model,
                  cwd: agent.cwd,
                  workspaceId: agent.workspaceId ?? null,
                  updatedAt: agent.updatedAt,
                });
              }
            } catch (error) {
              errors.push(`${connection.name}: ${error instanceof Error ? error.message : String(error)}`);
            }
          }
          sessions.sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")));
          return JSON.stringify({
            sessions: sessions.slice(0, max),
            ...(errors.length > 0 ? { errors } : {}),
          });
        },
      }),
      get_remote_session: tool({
        description:
          "Read one remote session's status, latest assistant reply and a short recent timeline. Use it to inspect progress or the result of a task sent with create_remote_session or send_remote_message.",
        inputSchema: zodSchema(
          z.object({
            connectionId: z.string(),
            sessionId: z.string(),
            limit: z
              .number()
              .int()
              .min(1)
              .max(30)
              .optional()
              .describe("Number of recent timeline entries to include. Defaults to 12."),
          }),
        ),
        execute: async ({ connectionId, sessionId, limit }) => {
          const resolved = this.resolveRemoteConnection(connectionId);
          if (typeof resolved === "string") return resolved;
          const max = Math.max(1, Math.min(30, limit ?? 12));
          try {
            const [found, timeline] = await Promise.all([
              resolved.client.fetchAgent(sessionId),
              resolved.client.fetchAgentTimeline(sessionId, { direction: "tail", limit: max }),
            ]);
            if (!found) {
              return `Session "${sessionId}" was not found on connection "${resolved.name}".`;
            }
            const agent = found.agent;
            let lastAssistantText: string | null = null;
            for (let index = timeline.entries.length - 1; index >= 0; index -= 1) {
              const item = timeline.entries[index]!.item;
              if (item.type === "assistant_message" && item.text.trim()) {
                lastAssistantText = item.text.trim();
                break;
              }
            }
            return JSON.stringify({
              connectionId,
              sessionId,
              connection: resolved.name,
              status: agent.status,
              title: agent.title,
              model: agent.model,
              cwd: agent.cwd,
              workspaceId: agent.workspaceId ?? null,
              updatedAt: agent.updatedAt,
              lastAssistantText,
              recent: timeline.entries.slice(-max).map((entry) => this.summarizeRemoteItem(entry.item)),
            });
          } catch (error) {
            return `Could not read remote session "${sessionId}" on "${resolved.name}": ${error instanceof Error ? error.message : String(error)}`;
          }
        },
      }),
      create_remote_session: tool({
        description:
          "Start a NEW session on a remote connection for a new request, then send the initial prompt to it. Use this whenever the user asks the local assistant to send a fresh task to a remote backend and did not explicitly ask to continue/take over a specific existing session. Never reuse an arbitrary existing session for a new request. Runs asynchronously; by default this conversation is notified when the first remote turn finishes. The user may be asked to approve the action according to policy.",
        inputSchema: zodSchema(
          z.object({
            connectionId: z.string().describe("Connection id from list_remote_connections."),
            prompt: z.string().describe("Initial task/message for the new remote session."),
            cwd: z
              .string()
              .optional()
              .describe("Remote working directory for the new session; defaults to the connection's first workspace."),
            provider: z
              .string()
              .optional()
              .describe("Remote provider/agent id; defaults to the first available provider on that connection."),
            model: z
              .string()
              .optional()
              .describe("Remote model id; defaults to that provider's default model."),
            mode: z.string().optional().describe("Working mode for the new session when the backend supports modes."),
            notify: z.boolean().optional().describe("Notify this conversation when it finishes. Defaults to true."),
          }),
        ),
        execute: async ({ connectionId, prompt, cwd, provider, model, mode, notify }) => {
          const resolved = this.resolveRemoteConnection(connectionId);
          if (typeof resolved === "string") return resolved;
          const cleaned = prompt.trim();
          if (!cleaned) return "The initial prompt for the remote session is empty.";
          const denied = await authorize(
            "remote_send",
            `${resolved.name} (${connectionId}) new session: ${cleaned.slice(0, 200)}`,
          );
          if (denied) return denied;

          let targetCwd = cwd?.trim() || "";
          if (!targetCwd) {
            try {
              const workspaces = await resolved.client.fetchWorkspaces();
              const workspace = workspaces.entries.find((entry) =>
                Boolean((entry.workspaceDirectory || entry.rootPath || "").trim()),
              );
              targetCwd = workspace?.workspaceDirectory || workspace?.rootPath || "";
            } catch (error) {
              return `Could not inspect workspaces on "${resolved.name}": ${error instanceof Error ? error.message : String(error)}`;
            }
          }
          if (!targetCwd) {
            return `Could not determine a working directory for a new session on "${resolved.name}". List its workspaces or pass cwd explicitly.`;
          }

          let snapshot;
          try {
            snapshot = await resolved.client.getProvidersSnapshot({ cwd: targetCwd });
          } catch (error) {
            return `Could not load providers on "${resolved.name}": ${error instanceof Error ? error.message : String(error)}`;
          }
          const requestedProvider = provider?.trim();
          const availableProviders = snapshot.entries.filter((entry) => entry.status === "ready" && entry.enabled);
          const chosenProvider = requestedProvider
            ? snapshot.entries.find((entry) => entry.provider === requestedProvider)
            : (availableProviders.find((entry) => entry.models.length > 0) ?? availableProviders[0]);
          if (requestedProvider && !chosenProvider) {
            return `Provider "${requestedProvider}" was not found on "${resolved.name}". Available: ${snapshot.entries
              .map((entry) => entry.provider)
              .join(", ") || "(none)"}.`;
          }
          if (!requestedProvider && !chosenProvider) {
            return `No available provider is ready on "${resolved.name}".`;
          }
          const chosenModel = model?.trim() ||
            chosenProvider?.models.find((entry) => entry.isDefault)?.id ||
            chosenProvider?.models[0]?.id;

          let created;
          try {
            created = await resolved.client.createAgent({
              provider: chosenProvider!.provider,
              cwd: targetCwd,
              ...(chosenModel ? { model: chosenModel } : {}),
              ...(mode?.trim() ? { mode: mode.trim() } : {}),
            });
          } catch (error) {
            return `Could not create a session on "${resolved.name}": ${error instanceof Error ? error.message : String(error)}`;
          }

          const shouldNotify = notify !== false;
          const dispose = shouldNotify
            ? this.watchRemoteTurn(
                resolved.client,
                resolved.id,
                resolved.name,
                created.id,
                conversationId(),
                created.title,
              )
            : null;
          try {
            await resolved.client.sendAgentMessage(created.id, cleaned);
          } catch (error) {
            dispose?.();
            return JSON.stringify({
              ok: false,
              connectionId,
              sessionId: created.id,
              connection: resolved.name,
              error: `Created session "${created.id}", but could not send the initial prompt: ${error instanceof Error ? error.message : String(error)}`,
            });
          }
          return JSON.stringify({
            ok: true,
            connectionId,
            sessionId: created.id,
            connection: resolved.name,
            provider: chosenProvider!.provider,
            model: chosenModel ?? null,
            cwd: targetCwd,
            notify: shouldNotify,
            guidance: shouldNotify
              ? "A new remote session is running. You will be notified in this conversation when it finishes; use get_remote_session to check on it meanwhile."
              : "A new remote session was started without a finish notification. Use get_remote_session to check on it.",
          });
        },
      }),
      send_remote_message: tool({
        description:
          "Continue an EXISTING session on a remote connection. Use this only when the user explicitly asks to continue, follow up on, or take over a specific existing session. For a new request/task, call create_remote_session instead of picking a random session. Runs asynchronously; by default this conversation is notified when the remote turn finishes. The user may be asked to approve the action according to policy.",
        inputSchema: zodSchema(
          z.object({
            connectionId: z.string().describe("Connection id from list_remote_connections."),
            sessionId: z.string().describe("Remote session/agent id from list_remote_sessions."),
            prompt: z.string().describe("Message to send to the remote session."),
            notify: z.boolean().optional().describe("Notify this conversation when it finishes. Defaults to true."),
          }),
        ),
        execute: async ({ connectionId, sessionId, prompt, notify }) => {
          const resolved = this.resolveRemoteConnection(connectionId);
          if (typeof resolved === "string") return resolved;
          const cleaned = prompt.trim();
          if (!cleaned) return "The message to the remote session is empty.";
          const denied = await authorize(
            "remote_send",
            `${resolved.name} (${connectionId}) session ${sessionId}: ${cleaned.slice(0, 200)}`,
          );
          if (denied) return denied;
          let agentTitle: string | null = null;
          try {
            const found = await resolved.client.fetchAgent(sessionId);
            if (!found) return `Session "${sessionId}" was not found on connection "${resolved.name}".`;
            if (found.agent.archivedAt) return `Session "${sessionId}" is archived.`;
            if (found.agent.status === "running") {
              return `Session "${sessionId}" is already running. Wait for it to finish before sending another message.`;
            }
            agentTitle = found.agent.title;
          } catch (error) {
            return `Could not inspect remote session "${sessionId}": ${error instanceof Error ? error.message : String(error)}`;
          }
          const shouldNotify = notify !== false;
          const dispose = shouldNotify
            ? this.watchRemoteTurn(
                resolved.client,
                resolved.id,
                resolved.name,
                sessionId,
                conversationId(),
                agentTitle,
              )
            : null;
          try {
            await resolved.client.sendAgentMessage(sessionId, cleaned);
          } catch (error) {
            dispose?.();
            return `Could not send message to "${sessionId}" on "${resolved.name}": ${error instanceof Error ? error.message : String(error)}`;
          }
          return JSON.stringify({
            ok: true,
            connectionId,
            sessionId,
            connection: resolved.name,
            notify: shouldNotify,
            guidance: shouldNotify
              ? "The remote agent is running. You will be notified in this conversation when it finishes; use get_remote_session to check on it meanwhile."
              : "Message sent without a finish notification. Use get_remote_session to check on it.",
          });
        },
      }),
      create_schedule: tool({
        description:
          "Create a cron schedule that sends a prompt to a new conversation (default) or to an existing conversation. The schedule runs while the app is open.",
        inputSchema: zodSchema(
          z.object({
            name: z.string().optional(),
            prompt: z.string().describe("Prompt sent on every run."),
            cron: z.string().describe("5-field cron expression (minute hour day-of-month month day-of-week)."),
            timezone: z.string().optional().describe("IANA timezone name; defaults to UTC."),
            target: z
              .object({
                type: z.enum(["new-agent", "agent"]),
                agentId: z.string().optional().describe("Conversation id for type agent."),
                cwd: z.string().optional(),
                provider: z.string().optional(),
                kind: z.enum(["personal", "workspace"]).optional(),
                model: z.string().optional(),
                mode: z.string().optional(),
                title: z.string().optional(),
              })
              .optional(),
            maxRuns: z.number().int().positive().optional().describe("Complete the schedule after this many runs."),
          }),
        ),
        execute: async (args) => {
          const caller = this.manager.getRecord(conversationId());
          if (!caller) throw new Error("The calling conversation was not found.");
          let target: ScheduleTarget;
          if (args.target?.type === "agent") {
            if (!args.target.agentId) throw new Error("An agent target needs agentId.");
            target = { type: "agent", agentId: args.target.agentId };
          } else if ((args.target?.kind ?? caller.kind) === "personal") {
            // A bot has one conversation, so its schedule lands in this thread.
            target = { type: "agent", agentId: caller.id };
          } else {
            const kind = args.target?.kind ?? caller.kind;
            const sameLocation = !args.target?.cwd && !args.target?.provider;
            const model = args.target?.model ?? (sameLocation ? caller.model ?? undefined : undefined);
            const mode = args.target?.mode ?? (sameLocation ? caller.modeId : undefined);
            target = {
              type: "new-agent",
              config: {
                provider: args.target?.provider ?? caller.provider,
                cwd: args.target?.cwd ?? caller.cwd,
                kind,
                ...(model ? { model } : {}),
                ...(mode ? { mode } : {}),
                ...(args.target?.title ? { title: args.target.title } : {}),
              },
            };
          }
          const record = this.scheduler.create({
            ...(args.name ? { name: args.name } : {}),
            prompt: args.prompt,
            cadence: {
              type: "cron",
              expression: args.cron,
              ...(args.timezone ? { timezone: args.timezone } : {}),
            },
            target,
            ...(args.maxRuns !== undefined ? { maxRuns: args.maxRuns } : {}),
          });
          return JSON.stringify({ schedule: summarizeSchedule(record) });
        },
      }),
      list_schedules: tool({
        description: "List cron schedules with their next run time and recent runs.",
        inputSchema: zodSchema(z.object({})),
        execute: async () => JSON.stringify({ schedules: this.scheduler.list().map(summarizeSchedule) }),
      }),
      delete_schedule: tool({
        description: "Delete a cron schedule by id.",
        inputSchema: zodSchema(z.object({ scheduleId: z.string() })),
        execute: async (args) => {
          this.scheduler.delete(args.scheduleId);
          return JSON.stringify({ ok: true, scheduleId: args.scheduleId });
        },
      }),
    };
  }

  private remoteConnections(): Array<{
    id: string;
    name: string;
    backend: string;
    mode: string;
    status: string;
    client: WriterBackend;
  }> {
    const snapshot = getRemoteConnectionSnapshot();
    const savedName = new Map(
      snapshot.savedConnections.map((entry) => [entry.id, entry.alias?.trim() || entry.label || ""]),
    );
    return snapshot.connections
      .filter((entry) => entry.client.kind !== "local" && entry.client.kind !== "demo")
      .map((entry) => ({
        id: entry.id,
        name: entry.alias?.trim() || savedName.get(entry.id) || entry.label,
        backend: entry.client.kind,
        mode: entry.mode,
        status: entry.client.getConnectionState().status,
        client: entry.client,
      }));
  }

  private resolveRemoteConnection(connectionId: string):
    | { id: string; name: string; backend: string; mode: string; status: string; client: WriterBackend }
    | string {
    const connection = this.remoteConnections().find((entry) => entry.id === connectionId);
    if (!connection) {
      return `Unknown remote connection "${connectionId}". Use list_remote_connections first.`;
    }
    if (connection.status !== "connected") {
      return `Connection "${connection.name}" is not connected (status: ${connection.status}).`;
    }
    return connection;
  }

  private summarizeRemoteItem(item: BackendTimelineItem): Record<string, unknown> {
    switch (item.type) {
      case "user_message":
        return { type: "user_message", text: item.text.slice(0, 2_000) };
      case "assistant_message":
        return { type: "assistant_message", text: item.text.slice(0, 4_000) };
      case "reasoning":
        return { type: "reasoning", text: item.text.slice(0, 500) };
      case "tool_call":
        return {
          type: "tool_call",
          name: item.name,
          status: item.status,
          ...(item.detail ? { detail: item.detail.slice(0, 300) } : {}),
        };
      case "error":
        return { type: "error", message: item.message };
      default:
        return { type: "other" };
    }
  }

  /** Watch one remote turn and post a notice back into the originating local conversation. */
  private watchRemoteTurn(
    client: WriterBackend,
    connectionId: string,
    connectionName: string,
    sessionId: string,
    conversationId: string,
    title: string | null,
  ): () => void {
    if (this.stopped) return () => {};
    let finished = false;
    let sawBusy = false;
    const startedAt = Date.now();
    let unsubscribeStream: (() => void) | null = null;
    let unsubscribeUpdate: (() => void) | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let clean = () => {};
    let dispose = () => {
      finished = true;
      clean();
    };
    clean = () => {
      unsubscribeStream?.();
      unsubscribeUpdate?.();
      if (pollTimer) clearInterval(pollTimer);
      pollTimer = null;
      this.remoteWatchers.delete(dispose);
    };
    const finish = (status: string) => {
      if (finished) return;
      finished = true;
      clean();
      void (async () => {
        if (this.stopped) return;
        let finalStatus = status;
        let result = "";
        let error = "";
        try {
          const [found, timeline] = await Promise.all([
            client.fetchAgent(sessionId).catch(() => null),
            client.fetchAgentTimeline(sessionId, { direction: "tail", limit: 20 }).catch(() => null),
          ]);
          if (found?.agent.status) finalStatus = found.agent.status;
          if (timeline) {
            for (let index = timeline.entries.length - 1; index >= 0; index -= 1) {
              const item = timeline.entries[index]!.item;
              if (item.type === "assistant_message" && item.text.trim()) {
                result = item.text.trim();
                break;
              }
            }
            for (let index = timeline.entries.length - 1; index >= 0; index -= 1) {
              const item = timeline.entries[index]!.item;
              if (item.type === "error") {
                error = item.message;
                break;
              }
            }
          }
        } catch {
          // The notice still reports the terminal event.
        }
        if (this.stopped) return;
        const lines = [
          "[Remote agent finished]",
          `Connection: ${connectionName} (${connectionId})`,
          `Session: ${sessionId}${title ? ` · ${title}` : ""}`,
          `Status: ${finalStatus}`,
          ...(error ? [`Error: ${error}`] : []),
          ...(result
            ? ["Result:", result.length > 4_000 ? `${result.slice(0, 4_000)}…` : result]
            : ["No final text reply."]),
          "Use get_remote_session to inspect it.",
        ];
        this.queueRemoteNotice(conversationId, lines.join("\n"));
      })();
    };
    unsubscribeStream = client.onAgentStream((message) => {
      if (message.agentId !== sessionId) return;
      const type = message.event.type;
      if (type === "turn_started") sawBusy = true;
      if (type === "turn_completed" || type === "turn_failed" || type === "turn_canceled") finish(type);
    });
    unsubscribeUpdate = client.onAgentUpdate((message) => {
      if (message.agentId !== sessionId) return;
      const status = message.agent.status;
      if (status === "running" || status === "initializing") {
        sawBusy = true;
        return;
      }
      if (status === "idle" || status === "error" || status === "closed") {
        if (sawBusy) finish(status);
      }
    });
    pollTimer = setInterval(() => {
      if (finished) return;
      void client
        .fetchAgent(sessionId)
        .then((found) => {
          if (finished || !found) return;
          const status = found.agent.status;
          if (status === "running" || status === "initializing") {
            sawBusy = true;
            return;
          }
          if (status === "error" || status === "closed") finish(status);
          else if (status === "idle" && (sawBusy || Date.now() - startedAt > 8_000)) finish("idle");
        })
        .catch(() => {});
    }, 3_000);
    this.remoteWatchers.add(dispose);
    return dispose;
  }

  private queueRemoteNotice(conversationId: string, text: string): void {
    if (this.stopped) return;
    const queue = this.remoteNotices.get(conversationId) ?? [];
    queue.push(text);
    this.remoteNotices.set(conversationId, queue);
    void this.flushRemoteNotices(conversationId);
  }

  private async flushRemoteNotices(conversationId: string): Promise<void> {
    if (this.stopped || this.flushingRemote.has(conversationId)) return;
    const queue = this.remoteNotices.get(conversationId);
    if (!queue || queue.length === 0) {
      this.remoteNotices.delete(conversationId);
      return;
    }
    const record = this.manager.getRecord(conversationId);
    if (!record || record.archivedAt) {
      this.remoteNotices.delete(conversationId);
      return;
    }
    if (record.status === "running") return;
    this.flushingRemote.add(conversationId);
    const text = queue.join("\n\n");
    this.remoteNotices.delete(conversationId);
    try {
      await this.manager.sendAgentMessage(conversationId, text);
    } catch {
      const pending = this.remoteNotices.get(conversationId) ?? [];
      pending.unshift(text);
      this.remoteNotices.set(conversationId, pending);
      setTimeout(() => void this.flushRemoteNotices(conversationId), 1_500);
    } finally {
      this.flushingRemote.delete(conversationId);
    }
  }

  private async migrateProviderSessions(): Promise<void> {
    const existingSessions = new Set(
      this.manager
        .listRecords({ includeArchived: true })
        .map((record) => record.providerSessionId),
    );
    const old = await this.backend.fetchAgents({
      filter: { includeArchived: true },
      page: { limit: 200 },
    }).catch(() => ({ entries: [], pageInfo: { hasMore: false, nextCursor: null } }));
    for (const { agent } of old.entries) {
      if (existingSessions.has(agent.id)) {
        const existing = this.manager
          .listRecords({ includeArchived: true })
          .find((record) => record.providerSessionId === agent.id);
        if (existing) this.conversationBySession.set(agent.id, existing.id);
        continue;
      }
      let timeline: BackendTimelineEntry[] = [];
      try {
        timeline = (await this.backend.fetchAgentTimeline(agent.id, { limit: 500 })).entries;
      } catch {
        timeline = [];
      }
      const meta: AdoptAgentMeta = { id: agent.id, kind: "personal", timeline };
      try {
        await this.manager.adoptAgent(agent, meta);
        this.conversationBySession.set(agent.id, agent.id);
      } catch (error) {
        console.log("[local-core] migrate session failed", { agentId: agent.id, message: String(error) });
      }
    }
    for (const record of this.manager.listRecords({ includeArchived: true })) {
      this.conversationBySession.set(record.providerSessionId, record.id);
    }
  }

  async connect(): Promise<void> {
    if (this.started) {
      await this.backend.connect();
      return;
    }
    await this.backend.connect();
    await this.store.hydrate();
    await this.manager.start();
    let bots = this.manager.listPersonalAgents();
    if (bots.length === 0) {
      this.manager.createPersonalIdentity(INITIAL_BOT_NAME);
      bots = this.manager.listPersonalAgents();
    }
    const initialBot = bots[0]!;
    await ensurePersonalFiles(initialBot.name);
    for (const bot of bots) {
      await ensureBotFiles(bot.name);
      await migrateLegacyCanvas(bot.name);
    }
    await migrateLegacyDiaryFolio();
    this.migrateConversationsToBots(initialBot.id);
    await this.migrateProviderSessions();
    await this.consolidateBotConversations();
    this.scheduler.start();
    this.started = true;
  }

  /** Keep one active conversation per bot; older threads stay archived. */
  private async consolidateBotConversations(): Promise<void> {
    for (const bot of this.manager.listPersonalAgents()) {
      const records = this.manager
        .listRecords({ agentId: bot.id })
        .filter((record) => record.kind === "personal");
      const [keep, ...extra] = records;
      if (keep && keep.title !== bot.name) {
        await this.manager.renameAgent(keep.id, bot.name).catch(() => {});
      }
      for (const record of extra) {
        await this.manager.archiveAgent(record.id).catch(() => {});
      }
    }
  }

  private resolveBotFiles(botId?: string): {
    soul: string;
    memory: string;
    label: string;
    name: string;
  } {
    // Conversations from before multi-bot have no owner id; use the initial bot.
    const identity = this.manager.getIdentity(botId ?? "") ?? this.manager.listPersonalAgents()[0];
    const name = identity?.name ?? INITIAL_BOT_NAME;
    const folder = botFolder(name);
    return {
      soul: `${folder}/SOUL.md`,
      memory: `${folder}/MEMORY.md`,
      label: `.clacko/bots/${name}/SOUL.md`,
      name,
    };
  }

  /** Fold legacy workspace conversations into the initial bot. */
  private migrateConversationsToBots(initialBotId: string): void {
    const root = appWorkspaceRoot();
    const botIds = new Set(
      this.manager.listIdentities().filter((identity) => identity.kind === "personal").map((identity) => identity.id),
    );
    for (const record of this.manager.listRecords({ includeArchived: true })) {
      if (record.kind === "personal" && botIds.has(record.agentId)) {
        if (record.cwd === root && !record.workspaceId) continue;
        this.manager.updateConversation(record.id, { cwd: root, workspaceId: null });
        continue;
      }
      this.manager.updateConversation(record.id, {
        agentId: initialBotId,
        kind: "personal",
        cwd: root,
        workspaceId: null,
      });
    }
  }

  async close(): Promise<void> {
    this.stopped = true;
    this.stopRemoteUpdates();
    for (const dispose of [...this.remoteWatchers]) dispose();
    this.remoteWatchers.clear();
    this.remoteNotices.clear();
    this.scheduler.stop();
    await this.store.flush();
    await this.manager.close();
    await this.backend.flush().catch(() => {});
  }

  reconfigure(options: LocalHarnessOptions): void {
    this.backend.reconfigure(options);
  }

  async flush(): Promise<void> {
    await this.store.flush();
    await this.backend.flush();
  }

  setReconnectEnabled(enabled: boolean): void {
    this.backend.setReconnectEnabled(enabled);
  }

  getConnectionState(): ConnectionState {
    return this.backend.getConnectionState();
  }

  subscribeConnectionStatus(listener: (state: ConnectionState) => void): () => void {
    return this.backend.subscribeConnectionStatus(listener);
  }

  getLastServerInfoMessage(): { version: string | null } | null {
    return this.backend.getLastServerInfoMessage();
  }

  setActiveAgent(_agentId: string | null): void {}

  fetchWorkspaces(): Promise<BackendWorkspacesResult> {
    return this.manager.fetchWorkspaces();
  }

  fetchAgents(options?: FetchAgentsOptions) {
    return this.manager.fetchAgents(options);
  }

  fetchAgent(agentId: string) {
    return this.manager.fetchAgent(agentId);
  }

  async createAgent(options: CreateAgentOptions): Promise<BackendAgent> {
    const meta = options.agentId ? { agentId: options.agentId } : { kind: "personal" as const };
    // Each bot is a single conversation: reuse its thread instead of opening a
    // second one. The provider session (and its compacted context) carries on.
    const botId = options.agentId ?? this.manager.listPersonalAgents()[0]?.id;
    if (botId) {
      const existing = this.manager
        .listRecords({ agentId: botId })
        .find((record) => record.kind === "personal");
      if (existing) {
        const fetched = await this.manager.fetchAgent(existing.id);
        if (fetched) return fetched.agent;
      }
    }
    const created = await this.manager.createAgent(options, meta);
    const identity = botId ? this.manager.getIdentity(botId) : undefined;
    if (identity?.kind === "personal" && created.title !== identity.name) {
      try {
        await this.manager.renameAgent(created.id, identity.name);
        const fetched = await this.manager.fetchAgent(created.id);
        if (fetched) return fetched.agent;
      } catch {
        // The bot name still shows in the UI; a failed rename should not block opening.
      }
    }
    return created;
  }

  async listBots(): Promise<BackendBot[]> {
    return this.manager.listPersonalAgents().map((bot) => ({
      id: bot.id,
      name: bot.name,
      avatar: bot.avatar,
      createdAt: bot.createdAt,
    }));
  }

  async createBot(name: string, avatar?: string): Promise<BackendBot> {
    const clean = validateBotName(name);
    const identity = this.manager.createPersonalIdentity(clean, avatar);
    await ensureBotFiles(identity.name);
    return {
      id: identity.id,
      name: identity.name,
      avatar: identity.avatar,
      createdAt: identity.createdAt,
    };
  }

  async renameBot(id: string, name: string): Promise<BackendBot> {
    return this.updateBot(id, { name });
  }

  async updateBot(id: string, patch: { name?: string; avatar?: string }): Promise<BackendBot> {
    const current = this.manager.getIdentity(id);
    if (!current || current.kind !== "personal" || current.archivedAt) {
      throw new Error(`Bot "${id}" was not found.`);
    }
    let identity = current;
    if (patch.name !== undefined) {
      const clean = validateBotName(patch.name);
      const duplicate = this.manager
        .listPersonalAgents()
        .some((bot) => bot.id !== id && bot.name.trim().toLowerCase() === clean.toLowerCase());
      if (duplicate) throw new Error(`A bot named "${clean}" already exists.`);
      if (current.name !== clean) {
        await renameBotFolder(current.name, clean);
        identity = this.manager.renameIdentity(id, clean);
        await ensureBotFiles(identity.name);
        for (const record of this.manager.listRecords({ agentId: id })) {
          if (record.kind === "personal" && record.title !== clean) {
            await this.manager.renameAgent(record.id, clean).catch(() => {});
          }
        }
      }
    }
    if (patch.avatar !== undefined) {
      identity = this.manager.setIdentityAvatar(id, patch.avatar);
    }
    return {
      id: identity.id,
      name: identity.name,
      avatar: identity.avatar,
      createdAt: identity.createdAt,
    };
  }

  async archiveBot(id: string): Promise<void> {
    const current = this.manager.getIdentity(id);
    if (!current || current.kind !== "personal" || current.archivedAt) {
      throw new Error(`Bot "${id}" was not found.`);
    }
    if (this.manager.listPersonalAgents().length <= 1) {
      throw new Error("Keep at least one bot.");
    }
    for (const record of this.manager.listRecords({ agentId: id })) {
      if (record.kind === "personal") {
        await this.manager.archiveAgent(record.id).catch(() => {});
      }
    }
    this.manager.archiveIdentity(id);
    await archiveBotFiles(current.name);
  }

  async appendAssistantMessage(agentId: string, text: string): Promise<void> {
    this.manager.appendAssistantMessage(agentId, text);
  }

  archiveAgent(agentId: string): Promise<void> {
    return this.manager.archiveAgent(agentId);
  }

  renameAgent(agentId: string, title: string): Promise<void> {
    return this.manager.renameAgent(agentId, title);
  }

  cancelAgent(agentId: string): Promise<void> {
    return this.manager.cancelAgent(agentId);
  }

  setAgentModel(agentId: string, model: string | null): Promise<void> {
    return this.manager.setAgentModel(agentId, model);
  }

  async setAgentRouting(agentId: string, routing: { provider?: string; model?: string | null }): Promise<void> {
    const record = this.manager.getRecord(agentId);
    if (!record) throw new Error(`Agent "${agentId}" was not found.`);
    if (!this.backend.setAgentRouting) throw new Error("This provider does not support routing.");
    await this.backend.setAgentRouting(record.providerSessionId, routing);
  }

  createMessageId(): string {
    return uniqueMessageId();
  }

  sendAgentMessage(
    agentId: string,
    text: string,
    options?: { messageId?: string; attachments?: BackendAttachment[] },
  ): Promise<void> {
    return this.manager.sendAgentMessage(agentId, text, options);
  }

  async retryAgentTurn(agentId: string, text?: string): Promise<void> {
    const record = this.manager.getRecord(agentId);
    if (!record) throw new Error(`Agent "${agentId}" was not found.`);
    if (!this.backend.retryAgentTurn) throw new Error("This provider does not support retrying a turn.");
    await this.backend.retryAgentTurn(record.providerSessionId, text);
  }

  fetchAgentTimeline(agentId: string, options?: FetchAgentTimelineOptions): Promise<BackendAgentTimeline> {
    return this.manager.fetchAgentTimeline(agentId, options);
  }

  listDirectory(cwd: string, path: string): Promise<BackendDirectory> {
    return this.manager.listDirectory(cwd, path);
  }

  readFile(cwd: string, path: string): Promise<BackendFile> {
    return this.manager.readFile(cwd, path);
  }

  writeTextFile(cwd: string, path: string, text: string): Promise<void> {
    return this.manager.writeTextFile(cwd, path, text);
  }

  async writeBinaryFile(cwd: string, path: string, bytes: Uint8Array): Promise<void> {
    if (!this.backend.writeBinaryFile) throw new Error("This provider does not support binary files.");
    await this.backend.writeBinaryFile(cwd, path, bytes);
  }

  createDirectory(cwd: string, path: string): Promise<void> {
    return this.manager.createDirectory(cwd, path);
  }

  moveEntry(cwd: string, from: string, to: string): Promise<void> {
    return this.manager.moveEntry(cwd, from, to);
  }

  trashEntry(cwd: string, path: string): Promise<void> {
    return this.manager.trashEntry(cwd, path);
  }

  async listSessionModes(options?: { cwd?: string }): Promise<BackendSessionMode[]> {
    if (!this.backend.listSessionModes) return [];
    return this.backend.listSessionModes(options);
  }

  async setSessionMode(agentId: string, modeId: string): Promise<void> {
    if (!this.backend.setSessionMode) throw new Error("This provider does not support session modes.");
    const record = this.manager.getRecord(agentId);
    if (!record) throw new Error(`Agent "${agentId}" was not found.`);
    await this.backend.setSessionMode(record.providerSessionId, modeId);
  }

  getProvidersSnapshot(options?: { cwd?: string }): Promise<BackendProvidersSnapshot> {
    return this.manager.getProvidersSnapshot(options);
  }

  respondToPermission(agentId: string, requestId: string, response: BackendPermissionResponse): Promise<void> {
    return this.manager.respondToPermission(agentId, requestId, response);
  }

  onAgentStream(listener: (message: BackendAgentStreamMessage) => void): () => void {
    return this.manager.onAgentStream(listener);
  }

  onAgentUpdate(listener: (message: BackendAgentUpdateMessage) => void): () => void {
    return this.manager.onAgentUpdate(listener);
  }

  onPermissionRequest(listener: (message: BackendPermissionRequestMessage) => void): () => void {
    return this.manager.onPermissionRequest(listener);
  }
}

export function createCoreLocalBackend(options: LocalHarnessOptions): CoreLocalBackend {
  return new CoreLocalBackend(options);
}

export type { AgentRecord };
