import type { AgentManager } from "./manager.ts";
import type { Scheduler } from "./scheduler.ts";
import type { ScheduleRecord, ScheduleTarget } from "./types.ts";

export interface ToolContext {
  agentId: string;
  manager: AgentManager;
  scheduler: Scheduler;
}

export interface OrchestrationTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  execute(args: Record<string, unknown>, context: ToolContext): Promise<Record<string, unknown>>;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || !value.trim()) throw new Error(`Missing required string argument "${key}".`);
  return value;
}

function optionalString(args: Record<string, unknown> | undefined, key: string): string | undefined {
  if (!args) return undefined;
  const value = args[key];
  return typeof value === "string" && value.trim() ? value : undefined;
}

function optionalBoolean(args: Record<string, unknown>, key: string): boolean | undefined {
  const value = args[key];
  return typeof value === "boolean" ? value : undefined;
}

function optionalNumber(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`Argument "${key}" must be a number.`);
  return value;
}

export function summarizeSchedule(record: ScheduleRecord): Record<string, unknown> {
  return {
    id: record.id,
    ...(record.name ? { name: record.name } : {}),
    prompt: record.prompt,
    cadence: record.cadence,
    target: record.target,
    status: record.status,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.nextRunAt ? { nextRunAt: record.nextRunAt } : {}),
    ...(record.lastRunAt ? { lastRunAt: record.lastRunAt } : {}),
    ...(record.maxRuns !== undefined ? { maxRuns: record.maxRuns } : {}),
    runs: record.runs.slice(-20),
  };
}

const CREATE_AGENT_TOOL: OrchestrationTool = {
  name: "create_agent",
  description:
    "Create a subagent under the calling agent and start it with an initial prompt. Runs asynchronously; you are notified when it finishes, fails, or needs permission. Defaults to the caller's provider, cwd, model and mode when omitted.",
  inputSchema: {
    type: "object",
    properties: {
      prompt: { type: "string", description: "Initial task prompt for the new agent." },
      cwd: { type: "string", description: "Working directory; defaults to the caller's cwd." },
      provider: { type: "string", description: "Provider kind; defaults to the caller's provider." },
      model: { type: "string", description: "Model id; defaults to the caller's model." },
      mode: { type: "string", description: "Session mode; defaults to the caller's mode." },
      title: { type: "string", description: "Short title for the new agent." },
      notifyOnFinish: {
        type: "boolean",
        description: "Notify the caller when the agent finishes, fails or needs permission. Defaults to true.",
      },
    },
    required: ["prompt"],
    additionalProperties: false,
  },
  async execute(args, context) {
    const caller = context.manager.getRecord(context.agentId);
    if (!caller) throw new Error(`Caller agent "${context.agentId}" was not found.`);
    const cwd = optionalString(args, "cwd") ?? caller.cwd;
    const provider = optionalString(args, "provider") ?? caller.provider;
    const sameLocation = cwd === caller.cwd && provider === caller.provider;
    const model = optionalString(args, "model") ?? (sameLocation ? caller.model ?? undefined : undefined);
    const mode = optionalString(args, "mode") ?? (sameLocation ? caller.modeId : undefined);
    const title = optionalString(args, "title");
    const notifyOnFinish = optionalBoolean(args, "notifyOnFinish") ?? true;
    const prompt = requireString(args, "prompt");
    const agent = await context.manager.createAgent(
      {
        provider,
        cwd,
        ...(model ? { model } : {}),
        ...(mode ? { mode } : {}),
      },
      {
        agentId: caller.agentId,
        parentId: context.agentId,
        notifyParentOnFinish: notifyOnFinish,
        channel: "agent",
        action: "create_agent",
        prompt,
      },
    );
    if (title) {
      try {
        await context.manager.renameAgent(agent.id, title);
      } catch {
        // Titles are optional; providers without rename still get the subagent.
      }
    }
    await context.manager.sendAgentMessage(agent.id, prompt);
    return {
      agentId: agent.id,
      provider,
      cwd,
      status: "running",
      guidance:
        notifyOnFinish
          ? "You will be notified when it finishes, fails or needs permission. Continue with other work instead of polling."
          : "The agent is running without finish notifications; use get_agent_status or list_agents to check on it.",
    };
  },
};

const GET_AGENT_STATUS_TOOL: OrchestrationTool = {
  name: "get_agent_status",
  description: "Return one agent's local status, metadata and latest assistant text.",
  inputSchema: {
    type: "object",
    properties: { agentId: { type: "string", description: "Agent id returned by create_agent or list_agents." } },
    required: ["agentId"],
    additionalProperties: false,
  },
  async execute(args, context) {
    const agentId = requireString(args, "agentId");
    const record = context.manager.getRecord(agentId);
    if (!record) throw new Error(`Agent "${agentId}" was not found.`);
    return {
      agentId: record.id,
      ownerAgentId: record.agentId,
      kind: record.kind,
      provider: record.provider,
      status: record.status,
      title: record.title,
      cwd: record.cwd,
      ...(record.parentId ? { parentId: record.parentId } : {}),
      model: record.model,
      ...(record.modeId ? { modeId: record.modeId } : {}),
      ...(record.archivedAt ? { archivedAt: record.archivedAt } : {}),
      ...(record.requiresAttention !== undefined ? { requiresAttention: record.requiresAttention } : {}),
      ...(record.lastError ? { lastError: record.lastError } : {}),
      ...(record.usage ? { usage: record.usage } : {}),
      lastAssistantText: context.manager.lastAssistantText(agentId),
      updatedAt: record.updatedAt,
    };
  },
};

const LIST_AGENTS_TOOL: OrchestrationTool = {
  name: "list_agents",
  description: "List known agents with their status and parent relationship.",
  inputSchema: {
    type: "object",
    properties: {
      includeArchived: { type: "boolean", description: "Include archived agents. Defaults to false." },
    },
    additionalProperties: false,
  },
  async execute(args, context) {
    const includeArchived = optionalBoolean(args, "includeArchived") ?? false;
    return {
      agents: context.manager.listRecords({ includeArchived }).map((record) => ({
        agentId: record.id,
        ownerAgentId: record.agentId,
        kind: record.kind,
        provider: record.provider,
        status: record.status,
        title: record.title,
        cwd: record.cwd,
        ...(record.parentId ? { parentId: record.parentId } : {}),
        ...(record.archivedAt ? { archivedAt: record.archivedAt } : {}),
        ...(record.requiresAttention !== undefined ? { requiresAttention: record.requiresAttention } : {}),
        updatedAt: record.updatedAt,
      })),
    };
  },
};

const SEND_AGENT_PROMPT_TOOL: OrchestrationTool = {
  name: "send_agent_prompt",
  description: "Send a follow-up prompt to an existing agent and optionally get notified when it finishes.",
  inputSchema: {
    type: "object",
    properties: {
      agentId: { type: "string" },
      prompt: { type: "string" },
      notifyOnFinish: { type: "boolean", description: "Notify the caller when the target finishes. Defaults to true." },
    },
    required: ["agentId", "prompt"],
    additionalProperties: false,
  },
  async execute(args, context) {
    const agentId = requireString(args, "agentId");
    const prompt = requireString(args, "prompt");
    const notifyOnFinish = optionalBoolean(args, "notifyOnFinish") ?? true;
    await context.manager.sendAgentPrompt(agentId, prompt, {
      callerAgentId: context.agentId,
      notifyOnFinish,
    });
    return { ok: true, agentId, status: "running", notifyOnFinish };
  },
};

const CANCEL_AGENT_TOOL: OrchestrationTool = {
  name: "cancel_agent",
  description: "Interrupt the running turn of an agent.",
  inputSchema: {
    type: "object",
    properties: { agentId: { type: "string" } },
    required: ["agentId"],
    additionalProperties: false,
  },
  async execute(args, context) {
    const agentId = requireString(args, "agentId");
    await context.manager.cancelAgent(agentId);
    return { ok: true, agentId };
  },
};

const ARCHIVE_AGENT_TOOL: OrchestrationTool = {
  name: "archive_agent",
  description: "Archive an agent (soft delete; its record and history stay on disk).",
  inputSchema: {
    type: "object",
    properties: { agentId: { type: "string" } },
    required: ["agentId"],
    additionalProperties: false,
  },
  async execute(args, context) {
    const agentId = requireString(args, "agentId");
    await context.manager.archiveAgent(agentId);
    return { ok: true, agentId };
  },
};

const RESPOND_TO_PERMISSION_TOOL: OrchestrationTool = {
  name: "respond_to_permission",
  description: "Answer a pending permission or question request from another agent.",
  inputSchema: {
    type: "object",
    properties: {
      agentId: { type: "string" },
      requestId: { type: "string" },
      behavior: { type: "string", enum: ["allow", "deny"] },
      selectedActionId: { type: "string" },
      answer: { type: "string" },
    },
    required: ["agentId", "requestId", "behavior"],
    additionalProperties: false,
  },
  async execute(args, context) {
    const agentId = requireString(args, "agentId");
    const requestId = requireString(args, "requestId");
    const behavior = requireString(args, "behavior");
    if (behavior !== "allow" && behavior !== "deny") throw new Error('behavior must be "allow" or "deny".');
    const selectedActionId = optionalString(args, "selectedActionId");
    const answer = optionalString(args, "answer");
    await context.manager.respondToPermission(agentId, requestId, {
      behavior,
      ...(selectedActionId ? { selectedActionId } : {}),
      ...(answer ? { answer } : {}),
    });
    return { ok: true, agentId, requestId };
  },
};

const CREATE_SCHEDULE_TOOL: OrchestrationTool = {
  name: "create_schedule",
  description:
    "Create a cron schedule that sends a prompt to a new agent (default, inheriting caller location/settings) or to an existing agent.",
  inputSchema: {
    type: "object",
    properties: {
      name: { type: "string" },
      prompt: { type: "string", description: "Prompt sent on every run." },
      cron: { type: "string", description: "5-field cron expression (minute hour day-of-month month day-of-week)." },
      timezone: { type: "string", description: "IANA timezone name; defaults to UTC." },
      target: {
        type: "object",
        properties: {
          type: { type: "string", enum: ["new-agent", "agent"] },
          agentId: { type: "string" },
          provider: { type: "string" },
          cwd: { type: "string" },
          kind: { type: "string", enum: ["personal", "workspace"] },
          model: { type: "string" },
          mode: { type: "string" },
          title: { type: "string" },
        },
        required: ["type"],
      },
      maxRuns: { type: "number", description: "Complete the schedule after this many runs." },
    },
    required: ["prompt", "cron"],
    additionalProperties: false,
  },
  async execute(args, context) {
    const caller = context.manager.getRecord(context.agentId);
    if (!caller) throw new Error(`Caller agent "${context.agentId}" was not found.`);
    const rawTarget = asRecord(args.target);
    let target: ScheduleTarget;
    if (rawTarget?.type === "agent") {
      target = { type: "agent", agentId: requireString(rawTarget, "agentId") };
    } else {
      const cwd = optionalString(rawTarget, "cwd") ?? caller.cwd;
      const provider = optionalString(rawTarget, "provider") ?? caller.provider;
      const sameLocation = cwd === caller.cwd && provider === caller.provider;
      const model = optionalString(rawTarget, "model") ?? (sameLocation ? caller.model ?? undefined : undefined);
      const mode = optionalString(rawTarget, "mode") ?? (sameLocation ? caller.modeId : undefined);
      const title = optionalString(rawTarget, "title");
      const explicitKind = optionalString(rawTarget, "kind");
      const kind = explicitKind === "personal" || explicitKind === "workspace"
        ? explicitKind
        : caller.kind === "personal"
          ? "personal"
          : undefined;
      target = {
        type: "new-agent",
        config: {
          provider,
          cwd,
          ...(kind ? { kind } : {}),
          ...(model ? { model } : {}),
          ...(mode ? { mode } : {}),
          ...(title ? { title } : {}),
        },
      };
    }
    const timezone = optionalString(args, "timezone");
    const maxRuns = optionalNumber(args, "maxRuns");
    const record = context.scheduler.create({
      ...(optionalString(args, "name") ? { name: optionalString(args, "name") } : {}),
      prompt: requireString(args, "prompt"),
      cadence: {
        type: "cron",
        expression: requireString(args, "cron"),
        ...(timezone ? { timezone } : {}),
      },
      target,
      ...(maxRuns !== undefined ? { maxRuns } : {}),
    });
    return { schedule: summarizeSchedule(record) };
  },
};

const LIST_SCHEDULES_TOOL: OrchestrationTool = {
  name: "list_schedules",
  description: "List cron schedules with their next run time and recent runs.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  async execute(_args, context) {
    return { schedules: context.scheduler.list().map(summarizeSchedule) };
  },
};

const DELETE_SCHEDULE_TOOL: OrchestrationTool = {
  name: "delete_schedule",
  description: "Delete a schedule.",
  inputSchema: {
    type: "object",
    properties: { scheduleId: { type: "string" } },
    required: ["scheduleId"],
    additionalProperties: false,
  },
  async execute(args, context) {
    const scheduleId = requireString(args, "scheduleId");
    context.scheduler.delete(scheduleId);
    return { ok: true, scheduleId };
  },
};

const LIST_WORKSPACES_TOOL: OrchestrationTool = {
  name: "list_workspaces",
  description:
    "List known workspaces (one per working directory) and their persistent workspace agents. Use with delegate_to_workspace.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  async execute(_args, context) {
    const identities = context.manager.listIdentities();
    return {
      workspaces: context.manager.listWorkspaces().map((workspace) => {
        const agent = identities.find((identity) => identity.kind === "workspace" && identity.workspaceId === workspace.id);
        return {
          workspaceId: workspace.id,
          cwd: workspace.cwd,
          name: workspace.name,
          ...(agent ? { agentId: agent.id } : {}),
          updatedAt: workspace.updatedAt,
        };
      }),
    };
  },
};

const DELEGATE_TO_WORKSPACE_TOOL: OrchestrationTool = {
  name: "delegate_to_workspace",
  description:
    "Create a new conversation under the workspace agent for a directory (reusing that workspace's persistent agent) and send it a task. Runs asynchronously; you are notified when it finishes, fails or needs permission.",
  inputSchema: {
    type: "object",
    properties: {
      prompt: { type: "string", description: "Task prompt for the workspace agent conversation." },
      cwd: { type: "string", description: "Workspace directory; required unless workspaceId is given." },
      workspaceId: { type: "string", description: "Existing workspace id from list_workspaces." },
      name: { type: "string", description: "Display name when creating the workspace/agent." },
      title: { type: "string", description: "Short title for the new conversation." },
      provider: { type: "string", description: "Provider kind; defaults to the workspace agent's provider." },
      model: { type: "string" },
      mode: { type: "string" },
      notifyOnFinish: {
        type: "boolean",
        description: "Notify the calling conversation when it finishes. Defaults to true.",
      },
    },
    required: ["prompt"],
    additionalProperties: false,
  },
  async execute(args, context) {
    const result = await context.manager.delegateToWorkspace(context.agentId, {
      prompt: requireString(args, "prompt"),
      ...(optionalString(args, "cwd") ? { cwd: optionalString(args, "cwd") } : {}),
      ...(optionalString(args, "workspaceId") ? { workspaceId: optionalString(args, "workspaceId") } : {}),
      ...(optionalString(args, "name") ? { name: optionalString(args, "name") } : {}),
      ...(optionalString(args, "title") ? { title: optionalString(args, "title") } : {}),
      ...(optionalString(args, "provider") ? { provider: optionalString(args, "provider") } : {}),
      ...(optionalString(args, "model") ? { model: optionalString(args, "model") } : {}),
      ...(optionalString(args, "mode") ? { mode: optionalString(args, "mode") } : {}),
      ...(optionalBoolean(args, "notifyOnFinish") !== undefined
        ? { notifyOnFinish: optionalBoolean(args, "notifyOnFinish") }
        : {}),
      channel: "agent",
    });
    return {
      ...result,
      guidance:
        "The workspace agent conversation is running. You will be notified when it finishes, fails or needs permission; continue with other work instead of polling.",
    };
  },
};

export const ORCHESTRATION_TOOLS: OrchestrationTool[] = [
  LIST_WORKSPACES_TOOL,
  DELEGATE_TO_WORKSPACE_TOOL,
  CREATE_AGENT_TOOL,
  GET_AGENT_STATUS_TOOL,
  LIST_AGENTS_TOOL,
  SEND_AGENT_PROMPT_TOOL,
  CANCEL_AGENT_TOOL,
  ARCHIVE_AGENT_TOOL,
  RESPOND_TO_PERMISSION_TOOL,
  CREATE_SCHEDULE_TOOL,
  LIST_SCHEDULES_TOOL,
  DELETE_SCHEDULE_TOOL,
];
