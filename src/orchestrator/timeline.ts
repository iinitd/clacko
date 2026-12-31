import type { BackendTimelineEntry, BackendTimelineItem } from "../backend/types.ts";
import type { MaterializedTimeline, TimelineEventRecord } from "./types.ts";

type AssistantItem = Extract<BackendTimelineItem, { type: "assistant_message" }>;
type ToolCallItem = Extract<BackendTimelineItem, { type: "tool_call" }>;
type ReasoningItem = Extract<BackendTimelineItem, { type: "reasoning" }>;

function makeEntry(item: BackendTimelineItem, timestamp: string, seq: number): BackendTimelineEntry {
  return {
    item: structuredClone(item),
    timestamp,
    seqStart: seq,
    seqEnd: seq,
    sourceSeqRanges: [],
  };
}

/**
 * Folds a persisted stream-event log into snapshot entries. Streaming pieces
 * that belong to the same item (assistant text deltas and its final replace,
 * tool call status updates, consecutive reasoning chunks) collapse into one
 * entry so timeline snapshots look like history rather than raw events.
 */
export function materializeTimeline(events: TimelineEventRecord[]): MaterializedTimeline {
  const entries: BackendTimelineEntry[] = [];
  const assistantEntries = new Map<string, BackendTimelineEntry>();
  const toolEntries = new Map<string, BackendTimelineEntry>();
  let lastReasoning: BackendTimelineEntry | null = null;
  let maxSeq = 0;

  for (const record of events) {
    if (record.seq > maxSeq) maxSeq = record.seq;
    if (record.event.type !== "timeline") continue;
    const item = record.event.item;

    if (item.type === "assistant_message" && item.messageId) {
      lastReasoning = null;
      const existing = assistantEntries.get(item.messageId);
      if (existing) {
        const target = existing.item as AssistantItem;
        target.text = item.replace ? item.text : target.text + item.text;
        existing.seqEnd = record.seq;
        continue;
      }
      const entry = makeEntry(item, record.timestamp, record.seq);
      assistantEntries.set(item.messageId, entry);
      entries.push(entry);
      continue;
    }

    if (item.type === "tool_call" && item.callId) {
      lastReasoning = null;
      const existing = toolEntries.get(item.callId);
      if (existing) {
        const target = existing.item as ToolCallItem;
        if (item.name) target.name = item.name;
        target.status = item.status;
        if (item.detail !== undefined) target.detail = item.detail;
        if (item.input !== undefined) target.input = item.input;
        existing.seqEnd = record.seq;
        continue;
      }
      const entry = makeEntry(item, record.timestamp, record.seq);
      toolEntries.set(item.callId, entry);
      entries.push(entry);
      continue;
    }

    if (item.type === "reasoning") {
      if (lastReasoning) {
        (lastReasoning.item as ReasoningItem).text += item.text;
        lastReasoning.seqEnd = record.seq;
        continue;
      }
      const entry = makeEntry(item, record.timestamp, record.seq);
      lastReasoning = entry;
      entries.push(entry);
      continue;
    }

    lastReasoning = null;
    entries.push(makeEntry(item, record.timestamp, record.seq));
  }

  return { entries, maxSeq };
}
