import type {
  ConnectionState as PaseoConnectionState,
  DaemonEvent,
  FetchAgentTimelinePayload,
  FetchAgentsEntry,
  FetchWorkspacesEntry,
  FileExplorerDirectoryPayload,
  FileReadResult,
} from "@getpaseo/client/internal/daemon-client";
import type {
  AgentModelDefinition as PaseoAgentModelDefinition,
  AgentPermissionRequest,
  AgentTimelineItem,
  AgentUsage as PaseoAgentUsage,
  UploadedImage,
} from "@getpaseo/protocol/agent-types";
import type {
  AgentSnapshotPayload,
  AgentStreamEventPayload,
  GetProvidersSnapshotResponseMessage,
} from "@getpaseo/protocol/messages";
import type {
  AgentModelDefinition,
  BackendAgent,
  BackendAgentEntry,
  BackendAgentStreamMessage,
  BackendAgentTimeline,
  BackendAgentUpdateMessage,
  BackendDirectory,
  BackendFile,
  BackendPermissionQuestion,
  BackendPermissionRequest,
  BackendPermissionRequestMessage,
  BackendProvidersSnapshot,
  BackendStreamEvent,
  BackendTimelineItem,
  BackendUsage,
  BackendWorkspaceEntry,
  ConnectionState,
} from "../types";

export function mapConnectionState(state: PaseoConnectionState): ConnectionState {
  switch (state.status) {
    case "connecting":
      return { status: state.status, attempt: state.attempt };
    case "disconnected":
      return { status: state.status, reason: state.reason };
    default:
      return { status: state.status };
  }
}

/**
 * Paseo providers report different subsets, so keep only the numbers they
 * actually sent and leave the rest undefined.
 */
function mapUsage(usage: PaseoAgentUsage | undefined): BackendUsage | undefined {
  if (!usage) return undefined;
  const next: BackendUsage = {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cachedTokens: usage.cachedInputTokens,
    costUsd: usage.totalCostUsd,
    contextUsedTokens: usage.contextWindowUsedTokens,
    contextMaxTokens: usage.contextWindowMaxTokens,
  };
  const entries = Object.entries(next).filter(
    ([, value]) => typeof value === "number" && Number.isFinite(value),
  );
  return entries.length > 0 ? (Object.fromEntries(entries) as BackendUsage) : undefined;
}

export function mapAgent(agent: AgentSnapshotPayload): BackendAgent {
  const usage = mapUsage(agent.lastUsage);
  return {
    id: agent.id,
    provider: agent.provider,
    cwd: agent.cwd,
    workspaceId: agent.workspaceId,
    model: agent.model,
    status: agent.status,
    title: agent.title,
    createdAt: agent.createdAt,
    updatedAt: agent.updatedAt,
    archivedAt: agent.archivedAt,
    ...(usage ? { usage } : {}),
  };
}

export function mapAgentEntry(entry: FetchAgentsEntry): BackendAgentEntry {
  return { agent: mapAgent(entry.agent) };
}

export function mapWorkspace(entry: FetchWorkspacesEntry): BackendWorkspaceEntry {
  const rootPath = entry.projectRootPath ?? entry.workspaceDirectory ?? "";
  return {
    id: entry.id,
    title: entry.title ?? null,
    name: entry.name,
    workspaceDirectory: entry.workspaceDirectory ?? rootPath,
    rootPath,
    customName: entry.projectCustomName ?? null,
    displayName: entry.projectDisplayName ?? entry.projectCustomName ?? entry.name,
    ...(entry.projectId ? { projectId: entry.projectId } : {}),
  };
}

function mapPermissionQuestions(
  input: AgentPermissionRequest["input"],
): BackendPermissionQuestion[] | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const rawQuestions = (input as Record<string, unknown>).questions;
  if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) return undefined;
  const questions: BackendPermissionQuestion[] = [];
  for (const [index, rawQuestion] of rawQuestions.entries()) {
    if (!rawQuestion || typeof rawQuestion !== "object" || Array.isArray(rawQuestion)) continue;
    const record = rawQuestion as Record<string, unknown>;
    const header = typeof record.header === "string" && record.header.trim()
      ? record.header.trim()
      : undefined;
    const question = typeof record.question === "string" && record.question.trim()
      ? record.question.trim()
      : header;
    if (!question) continue;
    const options = Array.isArray(record.options)
      ? record.options.flatMap((rawOption) => {
          if (!rawOption || typeof rawOption !== "object" || Array.isArray(rawOption)) return [];
          const option = rawOption as Record<string, unknown>;
          const label = typeof option.label === "string"
            ? option.label
            : typeof option.value === "string"
              ? option.value
              : undefined;
          if (!label) return [];
          return [{
            label,
            ...(typeof option.description === "string" && option.description
              ? { description: option.description }
              : {}),
          }];
        })
      : undefined;
    const key = typeof record.key === "string" && record.key.trim()
      ? record.key.trim()
      : header ?? `Question ${index + 1}`;
    questions.push({
      key,
      ...(header ? { header } : {}),
      question,
      ...(options ? { options } : {}),
      ...(record.multiSelect === true ? { multiSelect: true } : {}),
      ...(record.allowOther === true ? { allowOther: true } : {}),
      ...(typeof record.placeholder === "string" && record.placeholder
        ? { placeholder: record.placeholder }
        : {}),
      ...(record.allowEmpty === true ? { allowEmpty: true } : {}),
    });
  }
  return questions.length > 0 ? questions : undefined;
}

export function mapPermissionRequest(request: AgentPermissionRequest): BackendPermissionRequest {
  const questions = mapPermissionQuestions(request.input);
  return {
    id: request.id,
    kind: request.kind,
    name: request.name,
    ...(request.title ? { title: request.title } : {}),
    ...(request.description ? { description: request.description } : {}),
    ...(questions ? { questions } : {}),
    actions: request.actions?.map((action) => ({
      id: action.id,
      label: action.label,
      behavior: action.behavior,
    })),
  };
}

/** Uploaded images carried by a Paseo user_message timeline item. */
export function uploadedImagesForTimelineItem(item: AgentTimelineItem): UploadedImage[] {
  return item.type === "user_message" && item.images?.length ? item.images : [];
}

export function mapTimelineItem(item: AgentTimelineItem, images?: string[]): BackendTimelineItem {
  switch (item.type) {
    case "user_message":
      return {
        type: item.type,
        text: item.text,
        messageId: item.messageId,
        ...(images && images.length > 0 ? { images } : {}),
      };
    case "assistant_message":
      return { type: item.type, text: item.text, messageId: item.messageId };
    case "reasoning":
      return { type: item.type, text: item.text };
    case "tool_call": {
      const tool = item as AgentTimelineItem & { detail?: unknown; input?: unknown; command?: unknown };
      const detail =
        typeof tool.detail === "string"
          ? tool.detail
          : typeof tool.command === "string"
            ? tool.command
            : undefined;
      return {
        type: item.type,
        callId: item.callId,
        name: item.name,
        status: item.status,
        ...(detail ? { detail } : {}),
        ...(tool.input !== undefined ? { input: tool.input } : {}),
      };
    }
    case "error":
      return { type: item.type, message: item.message };
    default:
      return { type: "other" };
  }
}

export function mapStreamEvent(event: AgentStreamEventPayload, images?: string[]): BackendStreamEvent {
  switch (event.type) {
    case "timeline":
      return { type: event.type, item: mapTimelineItem(event.item, images) };
    case "permission_requested":
      return { type: event.type, request: mapPermissionRequest(event.request) };
    case "turn_completed": {
      const usage = mapUsage(event.usage);
      return usage ? { type: "turn_completed", usage } : { type: "turn_completed" };
    }
    case "thread_started":
    case "turn_started":
    case "turn_failed":
    case "turn_canceled":
    case "permission_resolved":
    case "attention_required":
      return { type: event.type };
    default:
      return { type: "other" };
  }
}

export function mapAgentStream(
  message: Extract<DaemonEvent, { type: "agent_stream" }>,
  images?: string[],
): BackendAgentStreamMessage {
  return {
    agentId: message.agentId,
    event: mapStreamEvent(message.event, images),
    ...(typeof message.seq === "number" ? { seq: message.seq } : {}),
    ...(typeof message.epoch === "string" ? { epoch: message.epoch } : {}),
  };
}

export function mapAgentUpdate(
  message: Extract<DaemonEvent, { type: "agent_update" }>,
): BackendAgentUpdateMessage | null {
  if (message.payload.kind !== "upsert") return null;
  return { agentId: message.agentId, agent: mapAgent(message.payload.agent) };
}

export function mapPermissionMessage(
  message: Extract<DaemonEvent, { type: "agent_permission_request" }>,
): BackendPermissionRequestMessage {
  return { agentId: message.agentId, request: mapPermissionRequest(message.request) };
}

export function mapAgentTimeline(
  timeline: FetchAgentTimelinePayload,
  imagesByEntry?: Array<string[] | undefined>,
): BackendAgentTimeline {
  return {
    agentId: timeline.agentId,
    agent: timeline.agent ? mapAgent(timeline.agent) : null,
    epoch: timeline.epoch,
    window: {
      minSeq: timeline.window.minSeq,
      maxSeq: timeline.window.maxSeq,
      nextSeq: timeline.window.nextSeq,
    },
    // Keep every entry and its sequence ranges, including unsupported items.
    // Hydration replays live events strictly after window.maxSeq.
    entries: timeline.entries.map((entry, index) => ({
      item: mapTimelineItem(entry.item, imagesByEntry?.[index]),
      timestamp: entry.timestamp,
      seqStart: entry.seqStart,
      seqEnd: entry.seqEnd,
      sourceSeqRanges: entry.sourceSeqRanges.map((range) => ({
        startSeq: range.startSeq,
        endSeq: range.endSeq,
      })),
    })),
  };
}

export function mapDirectory(directory: FileExplorerDirectoryPayload): BackendDirectory {
  return {
    path: directory.path,
    entries: directory.entries.map((entry) => ({
      name: entry.name,
      path: entry.path,
      kind: entry.kind,
      size: entry.size,
      modifiedAt: entry.modifiedAt,
    })),
  };
}

export function mapFile(file: FileReadResult): BackendFile {
  return {
    bytes: file.bytes,
    mime: file.mime,
    size: file.size,
    path: file.path,
    kind: file.kind,
    modifiedAt: file.modifiedAt,
  };
}

function mapModel(model: PaseoAgentModelDefinition): AgentModelDefinition {
  return {
    id: model.id,
    label: model.label,
    provider: model.provider,
    description: model.description,
    isDefault: model.isDefault,
  };
}

export function mapProvidersSnapshot(
  snapshot: GetProvidersSnapshotResponseMessage["payload"],
): BackendProvidersSnapshot {
  return {
    entries: snapshot.entries.map((entry) => ({
      provider: entry.provider,
      label: entry.label,
      status: entry.status,
      enabled: entry.enabled,
      error: entry.error,
      models: (entry.models ?? []).map(mapModel),
      defaultModeId: entry.defaultModeId,
    })),
  };
}
