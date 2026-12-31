import type { AgentIdentityRecord, AgentRecord, ScheduleRecord, TimelineEventRecord, WorkspaceRecord } from "./types.ts";

/** Platform-neutral persistence contracts used by the orchestration core. */
export interface ConversationPersistence {
  saveRecord(record: AgentRecord): void;
  loadRecords(): AgentRecord[];
  appendTimelineEvent(agentId: string, record: TimelineEventRecord): void;
  loadTimelineEvents(agentId: string): TimelineEventRecord[];
}

export interface IdentityPersistence {
  save(identity: AgentIdentityRecord): void;
  loadAll(): AgentIdentityRecord[];
}

export interface WorkspacePersistence {
  save(workspace: WorkspaceRecord): void;
  loadAll(): WorkspaceRecord[];
}

export interface SchedulePersistence {
  save(record: ScheduleRecord): void;
  loadAll(): ScheduleRecord[];
  delete(id: string): void;
}

/** In-memory implementations for tests and hosts that persist elsewhere. */
export class MemoryConversationStore implements ConversationPersistence {
  private readonly records = new Map<string, AgentRecord>();
  private readonly timelines = new Map<string, TimelineEventRecord[]>();

  saveRecord(record: AgentRecord): void {
    this.records.set(record.id, structuredClone(record));
  }

  loadRecords(): AgentRecord[] {
    return [...this.records.values()].map((record) => structuredClone(record));
  }

  appendTimelineEvent(agentId: string, record: TimelineEventRecord): void {
    const list = this.timelines.get(agentId) ?? [];
    list.push(structuredClone(record));
    this.timelines.set(agentId, list);
  }

  loadTimelineEvents(agentId: string): TimelineEventRecord[] {
    return (this.timelines.get(agentId) ?? []).map((record) => structuredClone(record));
  }
}

export class MemoryIdentityStore implements IdentityPersistence {
  private readonly identities = new Map<string, AgentIdentityRecord>();

  save(identity: AgentIdentityRecord): void {
    this.identities.set(identity.id, structuredClone(identity));
  }

  loadAll(): AgentIdentityRecord[] {
    return [...this.identities.values()].map((identity) => structuredClone(identity));
  }
}

export class MemoryWorkspaceStore implements WorkspacePersistence {
  private readonly workspaces = new Map<string, WorkspaceRecord>();

  save(workspace: WorkspaceRecord): void {
    this.workspaces.set(workspace.id, structuredClone(workspace));
  }

  loadAll(): WorkspaceRecord[] {
    return [...this.workspaces.values()].map((workspace) => structuredClone(workspace));
  }
}

export class MemoryScheduleStore implements SchedulePersistence {
  private readonly schedules = new Map<string, ScheduleRecord>();

  save(record: ScheduleRecord): void {
    this.schedules.set(record.id, structuredClone(record));
  }

  loadAll(): ScheduleRecord[] {
    return [...this.schedules.values()].map((record) => structuredClone(record));
  }

  delete(id: string): void {
    this.schedules.delete(id);
  }
}
