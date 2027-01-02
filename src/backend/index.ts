export type {
  AgentModelDefinition,
  BackendAgent,
  BackendAgentEntry,
  BackendAgentsResult,
  BackendAgentStatus,
  BackendAgentStreamMessage,
  BackendAgentTimeline,
  BackendAgentUpdateMessage,
  BackendAttachment,
  BackendDirectory,
  BackendDirectoryEntry,
  BackendFile,
  BackendGitChange,
  BackendGitCommit,
  BackendGitInfo,
  BackendKind,
  BackendPageInfo,
  BackendPermissionRequest,
  BackendPermissionRequestMessage,
  BackendPermissionResponse,
  BackendProviderEntry,
  BackendBot,
  BackendSessionMode,
  BackendProvidersSnapshot,
  BackendStreamEvent,
  BackendTimelineEntry,
  BackendTimelineItem,
  BackendUsage,
  BackendWorkspaceEntry,
  BackendWorkspacesResult,
  ConnectionState,
  CreateAgentOptions,
  FetchAgentsOptions,
  FetchAgentTimelineOptions,
  ProviderStatus,
  WriterBackend,
} from "./types";

export {
  connectWithTimeout,
  connectViaRelay,
  createPuffClient,
} from "./paseo/connection";

export { createOpenClawClient, connectOpenClawGateway } from "./openclaw/connection";
export type { OpenClawConnectionOptions } from "./openclaw/transport";

export { connectOpenCodeServer } from "./opencode/connection";
export { connectCodexServer } from "./codex/connection";
export type { CodexConnectionOptions } from "./codex/transport";
export { connectClackoDaemon } from "./clacko/connection";
export type { ClackoConnectionOptions } from "./clacko/adapter";
export { ClackoBackend } from "./clacko/adapter";
export { connectDshServer } from "./dsh/connection";
export type { DshConnectionOptions } from "./dsh/transport";
export { DshBackend } from "./dsh/adapter";
export { parseOpenCodePairLink, redeemOpenCodePairLink } from "./opencode/pair";
export type { OpenCodePairResult } from "./opencode/pair";
export type { OpenCodeConnectionOptions } from "./opencode/transport";

export { createLocalHarnessBackend, localHarnessWorkspaceRoot } from "./local";
export type { LocalHarnessOptions } from "./local";
export {
  getBackendService,
  listBackendServices,
  registerBackendService,
  type BackendServiceDefinition,
} from "./services";
import "./local/register";
