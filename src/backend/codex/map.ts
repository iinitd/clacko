import type { BackendTimelineItem, BackendUsage } from "../types";
import { asNumber, asRecord, asString, isoFromMilliseconds, isoFromSeconds } from "./wire";

function toolStatus(value: unknown): "running" | "completed" | "failed" | "canceled" {
  const status = asString(value);
  if (status === "completed" || status === "applied") return "completed";
  if (status === "failed" || status === "declined") return "failed";
  if (status === "canceled" || status === "cancelled") return "canceled";
  if (status === "inProgress" || status === "running" || status === "in_progress") return "running";
  return "completed";
}

function contentText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  const parts: string[] = [];
  for (const entry of value) {
    const record = asRecord(entry);
    const type = asString(record.type);
    if (type === "text" && typeof record.text === "string") parts.push(record.text);
  }
  return parts.join("");
}

function reasoningText(item: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const field of ["summary", "content"]) {
    const values = Array.isArray(item[field]) ? item[field] as unknown[] : [];
    for (const value of values) {
      if (typeof value === "string" && value.trim()) parts.push(value);
    }
  }
  return parts.join("\n");
}

function changePaths(item: Record<string, unknown>): string {
  const changes = Array.isArray(item.changes) ? item.changes : [];
  return changes
    .map((entry) => asString(asRecord(entry).path))
    .filter((entry): entry is string => Boolean(entry))
    .join(", ");
}

function toolCall(
  id: string,
  name: string,
  status: "running" | "completed" | "failed" | "canceled",
  detail?: string,
  input?: unknown,
): BackendTimelineItem {
  return {
    type: "tool_call",
    callId: id,
    name,
    status,
    ...(detail ? { detail } : {}),
    ...(input !== undefined ? { input } : {}),
  };
}

/** Map one Codex ThreadItem into the writer's timeline item vocabulary. */
export function mapThreadItem(raw: unknown): BackendTimelineItem | null {
  const item = asRecord(raw);
  const type = asString(item.type);
  const id = asString(item.id) ?? "";
  switch (type) {
    case "userMessage": {
      const text = contentText(item.content);
      if (!text) return null;
      const messageId = asString(item.clientId) ?? id;
      return { type: "user_message", text, ...(messageId ? { messageId } : {}) };
    }
    case "agentMessage": {
      const text = asString(item.text);
      if (text === undefined) return null;
      return { type: "assistant_message", text, ...(id ? { messageId: id } : {}), replace: true };
    }
    case "reasoning": {
      const text = reasoningText(item);
      return text ? { type: "reasoning", text } : null;
    }
    case "plan": {
      const text = asString(item.text) ?? "";
      return toolCall(id, "plan", "completed", text || undefined);
    }
    case "commandExecution": {
      const command = asString(item.command) ?? "";
      return toolCall(
        id,
        "command",
        toolStatus(item.status),
        command || asString(item.cwd),
        { command, cwd: asString(item.cwd) },
      );
    }
    case "fileChange": {
      const paths = changePaths(item);
      return toolCall(id, "apply_patch", toolStatus(item.status), paths || undefined, item.changes);
    }
    case "mcpToolCall": {
      const server = asString(item.server) ?? "";
      const tool = asString(item.tool) ?? "tool";
      const name = server ? `${server}/${tool}` : tool;
      const args = item.arguments;
      return toolCall(id, name, toolStatus(item.status), args !== undefined ? JSON.stringify(args).slice(0, 500) : undefined, args);
    }
    case "dynamicToolCall": {
      const tool = asString(item.tool) ?? "tool";
      const args = item.arguments;
      const failed = item.success === false;
      const status = failed ? "failed" : toolStatus(item.status);
      return toolCall(id, tool, status, args !== undefined ? JSON.stringify(args).slice(0, 500) : undefined, args);
    }
    case "collabAgentToolCall": {
      const tool = asString(item.tool) ?? "agent";
      return toolCall(id, tool, toolStatus(item.status), asString(item.prompt), item);
    }
    case "webSearch": {
      const query = asString(item.query) ?? asString(item.searchQuery) ?? "";
      return toolCall(id || `web:${query}`, "web_search", "completed", query || undefined);
    }
    case "imageView": {
      return toolCall(id, "view_image", "completed", asString(item.path));
    }
    case "contextCompaction": {
      return toolCall(id, "context_compaction", "completed");
    }
    default:
      return null;
  }
}

/**
 * Turn history from `thread/read` into timeline entries. Reasoning summaries
 * are already accumulated in history, so they are emitted whole.
 */
export function historyFromThread(thread: Record<string, unknown>): Array<{ item: BackendTimelineItem; timestamp: string }> {
  const turns = Array.isArray(thread.turns) ? thread.turns : [];
  const entries: Array<{ item: BackendTimelineItem; timestamp: string }> = [];
  for (const rawTurn of turns) {
    const turn = asRecord(rawTurn);
    const turnStarted = asNumber(turn.startedAt);
    const turnCompleted = asNumber(turn.completedAt);
    const fallbackMs = (turnCompleted ?? turnStarted) !== undefined
      ? (turnCompleted ?? turnStarted)! * 1000
      : Date.now();
    const items = Array.isArray(turn.items) ? turn.items : [];
    for (const rawItem of items) {
      const raw = asRecord(rawItem);
      const item = mapThreadItem(raw);
      if (!item) continue;
      const startedMs = asNumber(raw.startedAtMs);
      const completedMs = asNumber(raw.completedAtMs);
      const timestamp = isoFromMilliseconds(completedMs ?? startedMs, fallbackMs);
      entries.push({ item, timestamp });
    }
  }
  return entries;
}

export function usageFromTokenUsage(raw: unknown): BackendUsage | null {
  const tokenUsage = asRecord(raw);
  const total = asRecord(tokenUsage.total);
  const last = asRecord(tokenUsage.last);
  if (Object.keys(total).length === 0 && Object.keys(last).length === 0) return null;
  const usage: BackendUsage = {};
  const inputTokens = asNumber(total.inputTokens);
  const outputTokens = asNumber(total.outputTokens);
  const cached = asNumber(total.cachedInputTokens);
  const reasoning = asNumber(total.reasoningOutputTokens);
  const contextUsed = asNumber(last.totalTokens);
  const contextMax = asNumber(tokenUsage.modelContextWindow);
  if (inputTokens !== undefined) usage.inputTokens = inputTokens;
  if (outputTokens !== undefined) usage.outputTokens = outputTokens;
  if (cached !== undefined) usage.cachedTokens = cached;
  if (reasoning !== undefined) usage.reasoningTokens = reasoning;
  if (contextUsed !== undefined) usage.contextUsedTokens = contextUsed;
  if (contextMax !== undefined) usage.contextMaxTokens = contextMax;
  return Object.keys(usage).length > 0 ? usage : null;
}

export function timestampFromItem(raw: unknown): string {
  const item = asRecord(raw);
  return isoFromMilliseconds(asNumber(item.completedAtMs) ?? asNumber(item.startedAtMs));
}

export function sessionTimestamp(createdAt: unknown, updatedAt: unknown): { created: string; updated: string } {
  const updated = isoFromSeconds(updatedAt);
  const created = isoFromSeconds(createdAt, new Date(updated).getTime());
  return { created, updated };
}

export function basename(directory: string): string {
  const trimmed = directory.replace(/\/+$/, "");
  const name = trimmed.split("/").filter(Boolean).pop();
  return name || directory;
}
