import type {
  BackendAgentStatus,
  BackendDelegationInfo,
  BackendStreamEvent,
  BackendTimelineEntry,
  BackendUsage,
} from "../backend/types.ts";
import type { PolicyDecision } from "./policy.ts";

export type AgentKind = "personal" | "workspace";

/** Policy verdict recorded on a delegated conversation. */
export interface DelegationPolicyRecord {
  action: string;
  decision: PolicyDecision;
  rule: string;
  note?: string;
  approvedBy?: "policy" | "user";
  decidedAt: string;
}

/**
 * A workspace is a stable identity for one directory. Workspace agents are
 * attached to it, and all conversations with that workspace agent share its
 * project context and memory.
 */
export interface WorkspaceRecord {
  id: string;
  /** Normalized working directory. One workspace per cwd. */
  cwd: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string | null;
}

/**
 * Long-lived agent identity: one personal agent per user and one workspace
 * agent per workspace. Conversations belong to an identity; identity carries
 * role, workspace binding and default provider/model.
 */
export interface AgentIdentityRecord {
  id: string;
  kind: AgentKind;
  workspaceId?: string;
  cwd: string;
  name: string;
  /** Built-in bot avatar doodle id, when the identity is a personal bot. */
  avatar?: string;
  provider: string;
  model?: string | null;
  modeId?: string;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string | null;
}

/**
 * Persistent record of a conversation owned by the daemon. The provider
 * session id resumes the underlying harness session; clients see this record
 * as an "agent" with `id`, plus `agentId`/`kind` describing its owner.
 */
export interface AgentRecord {
  id: string;
  /** Identity this conversation belongs to. */
  agentId: string;
  kind: AgentKind;
  /** Provider kind, e.g. "opencode". */
  provider: string;
  providerSessionId: string;
  cwd: string;
  workspaceId?: string;
  model: string | null;
  modeId?: string;
  status: BackendAgentStatus;
  title: string | null;
  parentId?: string | null;
  /** Trigger source, policy verdict and lifetime for delegated/spawned conversations. */
  delegation?: BackendDelegationInfo;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string | null;
  requiresAttention?: boolean;
  /** Subagents created by an orchestration tool notify their parent on finish. */
  notifyParentOnFinish?: boolean;
  lastError?: string;
  usage?: BackendUsage;
  timelineEpoch: string;
}

/** One persisted stream event. `seq` is the daemon's per-agent sequence. */
export interface TimelineEventRecord {
  seq: number;
  timestamp: string;
  event: BackendStreamEvent;
}

export interface MaterializedTimeline {
  entries: BackendTimelineEntry[];
  maxSeq: number;
}

export interface ScheduleCadence {
  type: "cron";
  expression: string;
  /** IANA timezone name; absent means UTC. */
  timezone?: string;
}

export interface ScheduleNewAgentConfig {
  provider: string;
  cwd: string;
  model?: string;
  mode?: string;
  title?: string;
  /** Conversation role created on each run; omitted means the host default (workspace). */
  kind?: AgentKind;
}

export type ScheduleTarget =
  | { type: "agent"; agentId: string }
  | { type: "new-agent"; config: ScheduleNewAgentConfig };

export interface ScheduleRun {
  id: string;
  scheduledFor: string;
  startedAt: string;
  endedAt?: string;
  status: "running" | "succeeded" | "failed";
  agentId?: string;
  error?: string;
}

export interface ScheduleRecord {
  id: string;
  name?: string;
  prompt: string;
  cadence: ScheduleCadence;
  target: ScheduleTarget;
  status: "active" | "paused" | "completed";
  createdAt: string;
  updatedAt: string;
  nextRunAt?: string;
  lastRunAt?: string;
  maxRuns?: number;
  runs: ScheduleRun[];
}
