import {
  deleteAsync,
  getInfoAsync,
  makeDirectoryAsync,
  moveAsync,
  readAsStringAsync,
  readDirectoryAsync,
  writeAsStringAsync,
} from "expo-file-system/legacy";
import type {
  AgentIdentityRecord,
  AgentRecord,
  ConversationPersistence,
  IdentityPersistence,
  SchedulePersistence,
  ScheduleRecord,
  TimelineEventRecord,
  WorkspacePersistence,
  WorkspaceRecord,
} from "../../orchestrator/index";
import { appDataRoot, appWorkspaceRoot } from "../../storage/app-paths";

const ROOT = () => `${appDataRoot()}/clacko-core`;
const BOTS_FILE = () => `${appWorkspaceRoot()}/.clacko/bots/bots.json`;

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Expo-file-system persistence for the shared orchestration core. The core
 * interfaces are synchronous, so state lives in memory and writes are queued
 * serially; hydrate() loads everything once before the manager starts.
 */
export class ExpoCoreStore implements ConversationPersistence {
  private readonly records = new Map<string, AgentRecord>();
  private readonly timelines = new Map<string, TimelineEventRecord[]>();
  private readonly timelineText = new Map<string, string>();
  private readonly identityRecords = new Map<string, AgentIdentityRecord>();
  private readonly workspaceRecords = new Map<string, WorkspaceRecord>();
  private readonly scheduleRecords = new Map<string, ScheduleRecord>();
  private readonly timelineDirty = new Set<string>();
  private readonly timelineTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private queue: Promise<void> = Promise.resolve();

  readonly identities: IdentityPersistence = {
    save: (identity) => {
      this.identityRecords.set(identity.id, clone(identity));
      this.enqueue(() =>
        this.writeAtomic(
          BOTS_FILE(),
          `${JSON.stringify([...this.identityRecords.values()], null, 2)}\n`,
        ),
      );
    },
    loadAll: () => [...this.identityRecords.values()].map(clone),
  };

  readonly workspaces: WorkspacePersistence = {
    save: (workspace) => {
      this.workspaceRecords.set(workspace.id, clone(workspace));
      const copy = clone(workspace);
      this.enqueue(() => this.writeAtomic(`${ROOT()}/workspaces/${copy.id}.json`, JSON.stringify(copy, null, 2)));
    },
    loadAll: () => [...this.workspaceRecords.values()].map(clone),
  };

  readonly schedules: SchedulePersistence = {
    save: (record) => {
      this.scheduleRecords.set(record.id, clone(record));
      const copy = clone(record);
      this.enqueue(() => this.writeAtomic(`${ROOT()}/schedules/${copy.id}.json`, JSON.stringify(copy, null, 2)));
    },
    loadAll: () => [...this.scheduleRecords.values()].map(clone),
    delete: (id) => {
      this.scheduleRecords.delete(id);
      this.enqueue(async () => {
        await deleteAsync(`${ROOT()}/schedules/${id}.json`, { idempotent: true });
      });
    },
  };

  private enqueue(task: () => Promise<void>): void {
    this.queue = this.queue.then(task).catch((error) => {
      console.log("[local-core] persist failed", { message: String(error) });
    });
  }

  private async ensureDir(uri: string): Promise<void> {
    const info = await getInfoAsync(uri).catch(() => ({ exists: false } as const));
    if (!info.exists) await makeDirectoryAsync(uri, { intermediates: true });
  }

  private async writeAtomic(uri: string, content: string): Promise<void> {
    const directory = uri.slice(0, uri.lastIndexOf("/"));
    await this.ensureDir(directory);
    const temp = `${uri}.tmp`;
    await writeAsStringAsync(temp, content);
    await moveAsync({ from: temp, to: uri });
  }

  async hydrate(): Promise<void> {
    const root = ROOT();
    await this.ensureDir(`${root}/agents`);
    await this.ensureDir(`${root}/workspaces`);
    await this.ensureDir(`${root}/schedules`);
    const agentNames = await readDirectoryAsync(`${root}/agents`).catch(() => []);
    for (const name of agentNames) {
      const dir = `${root}/agents/${name}`;
      const recordRaw = await readAsStringAsync(`${dir}/record.json`).catch(() => "");
      if (!recordRaw.trim()) continue;
      try {
        const record = JSON.parse(recordRaw) as AgentRecord;
        if (!record?.id || !record.providerSessionId) continue;
        this.records.set(record.id, record);
        const text = await readAsStringAsync(`${dir}/timeline.jsonl`).catch(() => "");
        this.timelineText.set(record.id, text);
        const events: TimelineEventRecord[] = [];
        for (const line of text.split(/\r?\n/)) {
          if (!line.trim()) continue;
          try {
            const parsed = JSON.parse(line) as TimelineEventRecord;
            if (typeof parsed?.seq === "number" && parsed.event) events.push(parsed);
          } catch {
            // Drop a half-written trailing line; earlier events stay readable.
          }
        }
        this.timelines.set(record.id, events);
      } catch {
        // Ignore a damaged record; other conversations stay readable.
      }
    }
    const botsRaw = await readAsStringAsync(BOTS_FILE()).catch(() => "");
    if (botsRaw.trim()) {
      try {
        const parsed = JSON.parse(botsRaw) as unknown;
        const list = Array.isArray(parsed) ? parsed : [];
        for (const entry of list) {
          const identity = entry as AgentIdentityRecord;
          if (identity?.id && identity.kind) this.identityRecords.set(identity.id, identity);
        }
      } catch {}
    }
    const workspaceNames = await readDirectoryAsync(`${root}/workspaces`).catch(() => []);
    for (const name of workspaceNames) {
      if (!name.endsWith(".json")) continue;
      try {
        const parsed = JSON.parse(await readAsStringAsync(`${root}/workspaces/${name}`)) as WorkspaceRecord;
        if (parsed?.id) this.workspaceRecords.set(parsed.id, parsed);
      } catch {}
    }
    const scheduleNames = await readDirectoryAsync(`${root}/schedules`).catch(() => []);
    for (const name of scheduleNames) {
      if (!name.endsWith(".json")) continue;
      try {
        const parsed = JSON.parse(await readAsStringAsync(`${root}/schedules/${name}`)) as ScheduleRecord;
        if (parsed?.id && parsed.cadence && parsed.target) this.scheduleRecords.set(parsed.id, parsed);
      } catch {}
    }
  }

  private scheduleTimelineWrite(agentId: string): void {
    this.timelineDirty.add(agentId);
    if (this.timelineTimers.has(agentId)) return;
    this.timelineTimers.set(agentId, setTimeout(() => {
      this.timelineTimers.delete(agentId);
      if (!this.timelineDirty.delete(agentId)) return;
      this.enqueue(() => this.writeAtomic(
        `${ROOT()}/agents/${agentId}/timeline.jsonl`,
        this.timelineText.get(agentId) ?? "",
      ));
    }, 250));
  }

  async flush(): Promise<void> {
    for (const agentId of [...this.timelineDirty]) {
      const timer = this.timelineTimers.get(agentId);
      if (timer) clearTimeout(timer);
      this.timelineTimers.delete(agentId);
      this.timelineDirty.delete(agentId);
      const text = this.timelineText.get(agentId) ?? "";
      this.enqueue(() => this.writeAtomic(`${ROOT()}/agents/${agentId}/timeline.jsonl`, text));
    }
    for (const timer of this.timelineTimers.values()) clearTimeout(timer);
    this.timelineTimers.clear();
    await this.queue;
  }

  saveRecord(record: AgentRecord): void {
    this.records.set(record.id, clone(record));
    const copy = clone(record);
    this.enqueue(() => this.writeAtomic(`${ROOT()}/agents/${copy.id}/record.json`, JSON.stringify(copy, null, 2)));
  }

  loadRecords(): AgentRecord[] {
    return [...this.records.values()].map(clone);
  }

  appendTimelineEvent(agentId: string, record: TimelineEventRecord): void {
    const list = this.timelines.get(agentId) ?? [];
    list.push(clone(record));
    this.timelines.set(agentId, list);
    const previous = this.timelineText.get(agentId) ?? "";
    const prefix = previous.length > 0 && !previous.endsWith("\n") ? "\n" : "";
    const next = `${previous}${prefix}${JSON.stringify(record)}\n`;
    this.timelineText.set(agentId, next);
    this.scheduleTimelineWrite(agentId);
  }

  loadTimelineEvents(agentId: string): TimelineEventRecord[] {
    return (this.timelines.get(agentId) ?? []).map(clone);
  }
}
