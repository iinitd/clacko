import type { StreamItem } from "../types/stream";
import { useSessionStore } from "../stores/session-store";

const MAX_MESSAGE_CHARS = 12_000;
const AGENT_TIMEOUT_MS = 120_000;

type AssistantMessage = Extract<StreamItem, { kind: "assistant_message" }>;
type ErrorItem = Extract<StreamItem, { kind: "error" }>;

/**
 * Send one message from a web preview page to the active agent session and
 * resolve with the text of the assistant's reply for that turn.
 */
export async function askPreviewAgent(input: string): Promise<string> {
  const text = typeof input === "string" ? input.trim() : "";
  if (!text) throw new Error("Message is required.");
  if (text.length > MAX_MESSAGE_CHARS) {
    throw new Error(`Message is too long (max ${MAX_MESSAGE_CHARS} characters).`);
  }
  const initial = useSessionStore.getState();
  if (!initial.agentId) throw new Error("No active agent session.");
  if (initial.isStreaming || initial.queued.length > 0) {
    throw new Error("Agent is busy; wait for the current reply to finish.");
  }
  const agentId = initial.agentId;
  const initialItems = [...initial.tail, ...initial.head];
  const beforeAssistantIds = new Set(
    initialItems
      .filter((item): item is AssistantMessage => item.kind === "assistant_message")
      .map((item) => item.id),
  );
  const beforeErrorIds = new Set(
    initialItems.filter((item): item is ErrorItem => item.kind === "error").map((item) => item.id),
  );

  return new Promise<string>((resolve, reject) => {
    let settled = false;
    let sawRunning = false;

    const cleanup = () => {
      clearTimeout(timer);
      unsubscribe();
    };
    const finish = (complete: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      complete();
    };

    const unsubscribe = useSessionStore.subscribe((state) => {
      if (state.agentId !== agentId) {
        finish(() => reject(new Error("The active agent session changed before a reply arrived.")));
        return;
      }
      if (state.isStreaming) sawRunning = true;
      if (state.isStreaming || !sawRunning) return;

      const items = [...state.tail, ...state.head];
      const newErrors = items.filter(
        (item): item is ErrorItem => item.kind === "error" && !beforeErrorIds.has(item.id),
      );
      const newAssistants = items.filter(
        (item): item is AssistantMessage =>
          item.kind === "assistant_message" && !beforeAssistantIds.has(item.id),
      );
      const fallback = items.filter(
        (item): item is AssistantMessage => item.kind === "assistant_message",
      );
      const reply = newAssistants[newAssistants.length - 1] ?? fallback[fallback.length - 1];
      const lastError = newErrors[newErrors.length - 1];
      if (lastError && !newAssistants.length) {
        finish(() => reject(new Error(lastError.message)));
        return;
      }
      if (reply) {
        finish(() => resolve(reply.text));
        return;
      }
      finish(() => reject(new Error("The agent finished without a text reply.")));
    });

    const timer = setTimeout(() => {
      finish(() => reject(new Error("Timed out waiting for the agent reply.")));
    }, AGENT_TIMEOUT_MS);

    void useSessionStore.getState().sendMessage(text).then(
      () => {
        if (settled) return;
        const state = useSessionStore.getState();
        if (state.agentId === agentId && !state.isStreaming && !sawRunning) {
          finish(() => reject(new Error("Could not send the message to the agent.")));
        }
      },
      (error) => {
        finish(() => reject(error instanceof Error ? error : new Error(String(error))));
      },
    );
  });
}
