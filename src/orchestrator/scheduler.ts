import type { BackendAgent, BackendAttachment, CreateAgentOptions } from "../backend/types.ts";
import { nextRunAfter, parseCron, validateTimezone } from "./cron.ts";
import { newScheduleId, randomHex } from "./ids.ts";
import type { SchedulePersistence } from "./persistence.ts";
import type { AgentKind, ScheduleCadence, ScheduleRecord, ScheduleRun, ScheduleTarget } from "./types.ts";

/** The slice of AgentManager the scheduler needs. */
export interface ScheduleAgentRunner {
  createAgent(options: CreateAgentOptions, meta?: { kind?: AgentKind }): Promise<BackendAgent>;
  sendAgentMessage(
    agentId: string,
    text: string,
    options?: { messageId?: string; attachments?: BackendAttachment[] },
  ): Promise<void>;
}

export interface CreateScheduleInput {
  name?: string;
  prompt: string;
  cadence: ScheduleCadence;
  target: ScheduleTarget;
  maxRuns?: number;
}

export interface SchedulerOptions {
  store: SchedulePersistence;
  runner: ScheduleAgentRunner;
  now?: () => Date;
  checkIntervalMs?: number;
}

function validateTarget(target: ScheduleTarget): void {
  if (target.type === "agent") {
    if (!target.agentId || !target.agentId.trim()) throw new Error("Schedule target agentId is required.");
    return;
  }
  if (target.type === "new-agent") {
    if (!target.config?.provider?.trim()) throw new Error("Schedule target provider is required.");
    if (!target.config?.cwd?.trim()) throw new Error("Schedule target cwd is required.");
    if (target.config.kind !== undefined && target.config.kind !== "personal" && target.config.kind !== "workspace") {
      throw new Error('Schedule target kind must be "personal" or "workspace".');
    }
    return;
  }
  throw new Error("Unknown schedule target type.");
}

/** Cron-driven scheduler that creates agents or prompts existing ones. */
export class Scheduler {
  private readonly store: SchedulePersistence;
  private readonly runner: ScheduleAgentRunner;
  private readonly now: () => Date;
  private readonly checkIntervalMs: number;
  private readonly schedules = new Map<string, ScheduleRecord>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;

  constructor(options: SchedulerOptions) {
    this.store = options.store;
    this.runner = options.runner;
    this.now = options.now ?? (() => new Date());
    this.checkIntervalMs = options.checkIntervalMs ?? 30_000;
  }

  load(): void {
    this.schedules.clear();
    for (const record of this.store.loadAll()) {
      if (record.status === "active" && !record.nextRunAt) {
        try {
          record.nextRunAt = nextRunAfter(
            record.cadence.expression,
            this.now(),
            record.cadence.timezone,
          ).toISOString();
          this.store.save(record);
        } catch {
          // An invalid stored schedule cannot run; keep it visible in the list.
        }
      }
      this.schedules.set(record.id, record);
    }
  }

  start(): void {
    if (this.timer) return;
    this.load();
    this.timer = setInterval(() => {
      void this.tick();
    }, this.checkIntervalMs);
    (this.timer as { unref?: () => void }).unref?.();
    void this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  list(): ScheduleRecord[] {
    return [...this.schedules.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  get(id: string): ScheduleRecord | undefined {
    return this.schedules.get(id);
  }

  private requireSchedule(id: string): ScheduleRecord {
    const record = this.schedules.get(id);
    if (!record) throw new Error(`Schedule "${id}" was not found.`);
    return record;
  }

  create(input: CreateScheduleInput): ScheduleRecord {
    const prompt = input.prompt.trim();
    if (!prompt) throw new Error("Schedule prompt cannot be empty.");
    if (input.cadence.type !== "cron") throw new Error("Only cron schedule cadence is supported.");
    const expression = input.cadence.expression.trim();
    parseCron(expression);
    const timezone = input.cadence.timezone?.trim() || undefined;
    validateTimezone(timezone);
    validateTarget(input.target);
    if (input.maxRuns !== undefined && (!Number.isInteger(input.maxRuns) || input.maxRuns <= 0)) {
      throw new Error("maxRuns must be a positive integer.");
    }
    let id = newScheduleId();
    while (this.schedules.has(id)) id = newScheduleId();
    const now = this.now();
    const iso = now.toISOString();
    const record: ScheduleRecord = {
      id,
      ...(input.name?.trim() ? { name: input.name.trim() } : {}),
      prompt,
      cadence: { type: "cron", expression, ...(timezone ? { timezone } : {}) },
      target: input.target,
      status: "active",
      createdAt: iso,
      updatedAt: iso,
      nextRunAt: nextRunAfter(expression, now, timezone).toISOString(),
      ...(input.maxRuns !== undefined ? { maxRuns: input.maxRuns } : {}),
      runs: [],
    };
    this.store.save(record);
    this.schedules.set(id, record);
    return record;
  }

  pause(id: string): ScheduleRecord {
    const record = this.requireSchedule(id);
    if (record.status === "active") {
      record.status = "paused";
      delete record.nextRunAt;
      record.updatedAt = this.now().toISOString();
      this.store.save(record);
    }
    return record;
  }

  resume(id: string): ScheduleRecord {
    const record = this.requireSchedule(id);
    if (record.status === "paused") {
      record.status = "active";
      record.nextRunAt = nextRunAfter(
        record.cadence.expression,
        this.now(),
        record.cadence.timezone,
      ).toISOString();
      record.updatedAt = this.now().toISOString();
      this.store.save(record);
    }
    return record;
  }

  delete(id: string): void {
    this.requireSchedule(id);
    this.schedules.delete(id);
    this.store.delete(id);
  }

  async tick(now: Date = this.now()): Promise<ScheduleRun[]> {
    if (this.ticking) return [];
    this.ticking = true;
    const runs: ScheduleRun[] = [];
    try {
      const due = [...this.schedules.values()].filter((record) =>
        record.status === "active" &&
        record.nextRunAt !== undefined &&
        new Date(record.nextRunAt).getTime() <= now.getTime());
      for (const record of due) runs.push(await this.runSchedule(record, now));
    } finally {
      this.ticking = false;
    }
    return runs;
  }

  private async runSchedule(schedule: ScheduleRecord, now: Date): Promise<ScheduleRun> {
    const startedAt = now.toISOString();
    const run: ScheduleRun = {
      id: randomHex(4),
      scheduledFor: schedule.nextRunAt ?? startedAt,
      startedAt,
      status: "running",
      ...(schedule.target.type === "agent" ? { agentId: schedule.target.agentId } : {}),
    };
    schedule.runs.push(run);
    try {
      if (schedule.target.type === "agent") {
        await this.runner.sendAgentMessage(schedule.target.agentId, schedule.prompt);
      } else {
        const config = schedule.target.config;
        const agent = await this.runner.createAgent({
          provider: config.provider,
          cwd: config.cwd,
          ...(config.model ? { model: config.model } : {}),
          ...(config.mode ? { mode: config.mode } : {}),
        }, config.kind ? { kind: config.kind } : undefined);
        run.agentId = agent.id;
        await this.runner.sendAgentMessage(agent.id, schedule.prompt);
      }
      run.status = "succeeded";
    } catch (error) {
      run.status = "failed";
      run.error = error instanceof Error ? error.message : String(error);
    }
    const endedAt = this.now().toISOString();
    run.endedAt = endedAt;
    schedule.lastRunAt = startedAt;
    schedule.updatedAt = endedAt;
    if (schedule.maxRuns !== undefined && schedule.runs.length >= schedule.maxRuns) {
      schedule.status = "completed";
      delete schedule.nextRunAt;
    } else {
      schedule.nextRunAt = nextRunAfter(
        schedule.cadence.expression,
        new Date(startedAt),
        schedule.cadence.timezone,
      ).toISOString();
    }
    this.store.save(schedule);
    return run;
  }
}
