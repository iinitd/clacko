import type {
  AgentModelDefinition,
  BackendAgent,
  BackendAgentStatus,
  BackendAgentsResult,
  BackendProvidersSnapshot,
  BackendUsage,
  BackendWorkspaceEntry,
  BackendWorkspacesResult,
  CreateAgentOptions,
  FetchAgentsOptions,
} from "../types";
import { basename, sessionTimestamp, usageFromTokenUsage } from "./map";
import type { CodexTransport } from "./transport";
import { asBoolean, asNumber, asRecord, asString, CodexRpcError, isoFromSeconds } from "./wire";

const PROVIDER = "codex";
const MAX_THREAD_PAGE = 100;
const MAX_WORKSPACE_SCAN = 300;

const MODE_PRESETS: Record<string, { approvalPolicy: string; sandbox: string }> = {
  auto: { approvalPolicy: "on-request", sandbox: "workspace-write" },
  "read-only": { approvalPolicy: "on-request", sandbox: "read-only" },
  "full-access": { approvalPolicy: "never", sandbox: "danger-full-access" },
};

function clampLimit(value: number | undefined, fallback: number): number {
  const limit = value ?? fallback;
  if (!Number.isFinite(limit)) return fallback;
  return Math.max(1, Math.min(MAX_THREAD_PAGE, Math.floor(limit)));
}

function threadTitle(thread: Record<string, unknown>): string | null {
  const name = asString(thread.name)?.trim();
  if (name) return name;
  const preview = asString(thread.preview)?.trim();
  if (!preview) return null;
  const firstLine = preview.split("\n")[0]?.trim() ?? preview;
  return firstLine.length > 120 ? `${firstLine.slice(0, 117)}...` : firstLine;
}

function threadStatus(thread: Record<string, unknown>): BackendAgentStatus {
  const status = asRecord(thread.status);
  switch (asString(status.type)) {
    case "active":
      return "running";
    case "systemError":
      return "error";
    case "notLoaded":
    case "idle":
    default:
      return "idle";
  }
}

function isArchivedResumeError(error: unknown): boolean {
  return error instanceof Error && /archiv/i.test(error.message);
}

function isNotFoundError(error: unknown): boolean {
  return error instanceof Error && /not found|no such thread|unknown thread|does not exist/i.test(error.message);
}

/** Thread records, model catalogs and working directories from Codex app-server. */
export class CodexSessions {
  private readonly agents = new Map<string, BackendAgent>();
  private readonly loaded = new Set<string>();
  private readonly archived = new Set<string>();

  constructor(private readonly transport: CodexTransport) {}

  getAgent(id: string): BackendAgent | null {
    return this.agents.get(id) ?? null;
  }

  upsertThread(raw: unknown, options?: { model?: string | null; archivedAt?: string | null }): BackendAgent | null {
    const thread = asRecord(raw);
    const id = asString(thread.id);
    if (!id) return null;
    const previous = this.agents.get(id);
    const times = sessionTimestamp(thread.createdAt, thread.updatedAt);
    const cwd = asString(thread.cwd) ?? previous?.cwd ?? "";
    const next: BackendAgent = {
      id,
      provider: PROVIDER,
      cwd,
      workspaceId: cwd ? `${PROVIDER}:${cwd}` : previous?.workspaceId ?? "",
      model: asString(thread.model) ?? options?.model ?? previous?.model ?? null,
      status: threadStatus(thread),
      title: threadTitle(thread) ?? previous?.title ?? null,
      createdAt: times.created,
      updatedAt: times.updated,
      archivedAt: options?.archivedAt ?? previous?.archivedAt ?? null,
      ...(previous?.usage ? { usage: previous.usage } : {}),
    };
    this.agents.set(id, next);
    return next;
  }

  updateStatus(id: string, status: BackendAgentStatus): BackendAgent | null {
    const agent = this.agents.get(id);
    if (!agent) return null;
    if (agent.status === status) return agent;
    const next = { ...agent, status };
    this.agents.set(id, next);
    return next;
  }

  updateTitle(id: string, title: string): BackendAgent | null {
    const agent = this.agents.get(id);
    if (!agent) return null;
    const next = { ...agent, title, updatedAt: new Date().toISOString() };
    this.agents.set(id, next);
    return next;
  }

  updateUsage(id: string, usage: BackendAgent["usage"]): BackendAgent | null {
    const agent = this.agents.get(id);
    if (!agent || !usage) return agent ?? null;
    const next = { ...agent, usage: { ...(agent.usage ?? {}), ...usage } };
    this.agents.set(id, next);
    return next;
  }

  setAgentModel(id: string, model: string | null): BackendAgent | null {
    const agent = this.agents.get(id);
    if (!agent) return null;
    if (!model) throw new Error("Select a Codex model first.");
    const next = { ...agent, model };
    this.agents.set(id, next);
    return next;
  }

  markLoaded(id: string): void {
    this.loaded.add(id);
  }

  clearLoaded(): void {
    this.loaded.clear();
  }

  private async listThreads(options: {
    limit: number;
    cursor?: string | null;
    archived?: boolean;
    cwd?: string;
  }): Promise<{ data: Record<string, unknown>[]; nextCursor: string | null }> {
    const response = asRecord(await this.transport.request("thread/list", {
      limit: options.limit,
      sortKey: "updated_at",
      sortDirection: "desc",
      ...(options.archived ? { archived: true } : {}),
      ...(options.cursor ? { cursor: options.cursor } : {}),
      ...(options.cwd ? { cwd: options.cwd } : {}),
    }));
    const data = Array.isArray(response.data)
      ? response.data.map(asRecord).filter((row) => Boolean(asString(row.id)))
      : [];
    return { data, nextCursor: asString(response.nextCursor) ?? null };
  }

  async fetchWorkspaces(): Promise<BackendWorkspacesResult> {
    const seen = new Set<string>();
    const entries: BackendWorkspaceEntry[] = [];
    const add = (directory: string) => {
      if (!directory || seen.has(directory)) return;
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
    };
    let cursor: string | null = null;
    let scanned = 0;
    do {
      const page = await this.listThreads({
        limit: Math.min(MAX_THREAD_PAGE, MAX_WORKSPACE_SCAN - scanned),
        cursor,
      });
      for (const row of page.data) {
        const agent = this.upsertThread(row);
        if (agent?.cwd) add(agent.cwd);
      }
      scanned += page.data.length;
      cursor = page.data.length > 0 ? page.nextCursor : null;
    } while (cursor && scanned < MAX_WORKSPACE_SCAN);
    for (const agent of this.agents.values()) {
      if (agent.cwd && !agent.archivedAt) add(agent.cwd);
    }
    return { entries, pageInfo: { hasMore: false, nextCursor: null } };
  }

  async fetchAgents(options?: FetchAgentsOptions): Promise<BackendAgentsResult> {
    const limit = clampLimit(options?.page?.limit, 100);
    const includeArchived = options?.filter?.includeArchived === true;
    const page = await this.listThreads({
      limit,
      cursor: options?.page?.cursor,
      archived: false,
    });
    const entries: Array<{ agent: BackendAgent }> = [];
    for (const row of page.data) {
      const agent = this.upsertThread(row);
      if (agent) entries.push({ agent });
    }
    if (includeArchived && !options?.page?.cursor) {
      const archivedPage = await this.listThreads({ limit, archived: true }).catch(() => ({ data: [], nextCursor: null }));
      for (const row of archivedPage.data) {
        const id = asString(row.id);
        if (!id) continue;
        this.archived.add(id);
        const agent = this.upsertThread(row, { archivedAt: isoFromSeconds(row.updatedAt) });
        if (agent) entries.push({ agent });
      }
    }
    return {
      entries,
      pageInfo: { hasMore: Boolean(page.nextCursor), nextCursor: page.nextCursor },
    };
  }

  async fetchAgent(id: string): Promise<{ agent: BackendAgent } | null> {
    if (!id) return null;
    let response: Record<string, unknown>;
    try {
      response = asRecord(await this.transport.request("thread/read", { threadId: id }));
    } catch (error) {
      if (isNotFoundError(error)) return null;
      throw error;
    }
    const agent = this.upsertThread(response.thread, {
      ...(this.archived.has(id) ? { archivedAt: this.agents.get(id)?.archivedAt ?? new Date().toISOString() } : {}),
    });
    if (!agent) throw new CodexRpcError("PROTOCOL_ERROR", "Codex returned a thread without an id.");
    return { agent };
  }

  async ensureAgent(id: string): Promise<BackendAgent> {
    const cached = this.agents.get(id);
    if (cached) return cached;
    const fetched = await this.fetchAgent(id);
    if (!fetched) throw new CodexRpcError("RPC_ERROR", `Codex thread ${id} no longer exists.`);
    return fetched.agent;
  }

  async ensureLoaded(id: string): Promise<void> {
    if (this.loaded.has(id)) return;
    const resume = async () => {
      const response = asRecord(await this.transport.request("thread/resume", { threadId: id }));
      if (response.thread) this.upsertThread(response.thread, { model: asString(response.model) ?? null });
      this.loaded.add(id);
      this.archived.delete(id);
    };
    try {
      await resume();
    } catch (error) {
      if (error instanceof Error && /already loaded|already open/i.test(error.message)) {
        this.loaded.add(id);
        return;
      }
      if (!isArchivedResumeError(error)) throw error;
      try {
        await this.transport.request("thread/unarchive", { threadId: id });
      } catch (unarchiveError) {
        if (!(unarchiveError instanceof Error && /not archived|already/i.test(unarchiveError.message))) {
          throw unarchiveError;
        }
      }
      await resume();
    }
  }

  async createAgent(options: CreateAgentOptions): Promise<BackendAgent> {
    if (!options.cwd) throw new Error("Codex conversations require a working directory.");
    const preset = MODE_PRESETS[options.mode?.trim() ?? ""] ?? MODE_PRESETS.auto;
    const response = asRecord(await this.transport.request("thread/start", {
      cwd: options.cwd,
      approvalPolicy: preset.approvalPolicy,
      sandbox: preset.sandbox,
      ...(options.model ? { model: options.model } : {}),
      ...(options.systemPrompt?.trim() ? { developerInstructions: options.systemPrompt } : {}),
    }));
    const thread = asRecord(response.thread);
    const agent = this.upsertThread(thread, { model: asString(response.model) ?? null });
    if (!agent) throw new CodexRpcError("PROTOCOL_ERROR", "Codex did not return the created thread.");
    this.loaded.add(agent.id);
    return agent;
  }

  async archiveAgent(id: string): Promise<void> {
    await this.transport.request("thread/archive", { threadId: id });
    this.loaded.delete(id);
    this.archived.add(id);
    const agent = this.agents.get(id);
    if (agent) this.agents.set(id, { ...agent, archivedAt: new Date().toISOString(), status: "closed" });
  }

  async renameAgent(id: string, title: string): Promise<void> {
    const name = title.trim();
    if (!name) throw new Error("Conversation name cannot be empty.");
    await this.transport.request("thread/name/set", { threadId: id, name });
    this.updateTitle(id, name);
  }

  async snapshotProviders(): Promise<BackendProvidersSnapshot> {
    let models: AgentModelDefinition[] = [];
    let error: string | undefined;
    try {
      const response = asRecord(await this.transport.request("model/list", {}));
      const rows = Array.isArray(response.data) ? response.data.map(asRecord) : [];
      models = rows.flatMap((model) => {
        const id = asString(model.id);
        if (!id) return [];
        const efforts = Array.isArray(model.supportedReasoningEfforts)
          ? model.supportedReasoningEfforts
              .map((entry) => asString(asRecord(entry).reasoningEffort))
              .filter((entry): entry is string => Boolean(entry))
          : [];
        const description = asString(model.description);
        return [{
          id,
          label: asString(model.displayName) ?? id,
          provider: PROVIDER,
          ...(description ? { description } : {}),
          isDefault: asBoolean(model.isDefault) === true,
          ...(efforts.length > 0 ? { reasoning: { supported: true, efforts } } : {}),
        } satisfies AgentModelDefinition];
      });
      if (models.length > 0 && !models.some((model) => model.isDefault)) {
        models = models.map((model, index) => index === 0 ? { ...model, isDefault: true } : model);
      }
    } catch (caught) {
      error = caught instanceof Error ? caught.message : "Codex model/list failed.";
    }
    return {
      entries: [{
        provider: PROVIDER,
        label: "Codex",
        status: models.length > 0 ? "ready" : "unavailable",
        enabled: models.length > 0,
        ...(models.length === 0 ? { error: error ?? "No Codex models are available for this server." } : {}),
        models,
      }],
    };
  }

  updateUsageFromThread(id: string, tokenUsage: unknown): BackendUsage | undefined {
    const usage = usageFromTokenUsage(tokenUsage);
    if (usage) this.updateUsage(id, usage);
    return usage ?? undefined;
  }
}
