import { AppState, Platform } from "react-native";
import { useSessionStore } from "../stores/session-store";
import { selectActiveConnectionState, useConnectionStore } from "../stores/connection-store";
import { useAgentActivityStore } from "../stores/agent-activity-store";
import type { ClackoStatusWidgetProps } from "./clacko-status-widget";

type WidgetHandle = {
  updateSnapshot: (props: ClackoStatusWidgetProps) => void;
};

let started = false;
let lastKey = "";

function workspaceTitle(cwd: string | null): string {
  if (!cwd) return "Clacko";
  const parts = cwd.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? "Clacko";
}

function currentProps(): ClackoStatusWidgetProps {
  const session = useSessionStore.getState();
  const connectionStatus = selectActiveConnectionState(useConnectionStore.getState()).status;
  const running = useAgentActivityStore.getState().running;
  const anyRunning = session.isStreaming || Object.keys(running).length > 0;

  let status: ClackoStatusWidgetProps["status"];
  let detail: string;
  if (connectionStatus !== "connected") {
    status = "offline";
    detail = "Not connected";
  } else if (session.pendingPermission) {
    status = "waiting";
    detail = "Waiting for you";
  } else if (anyRunning) {
    status = "running";
    detail = "Working…";
  } else {
    status = "idle";
    detail = "Idle";
  }

  return {
    status,
    title: workspaceTitle(session.cwd),
    detail,
    updatedAt: Date.now(),
  };
}

/**
 * Keeps the iOS home screen widget's snapshot in step with the active session.
 * Best-effort: older dev clients without the ExpoWidgets native module simply
 * skip the sync, and a failed widget write never affects the app.
 */
export function startWidgetSync(): void {
  if (started || Platform.OS !== "ios") return;
  started = true;

  let widget: WidgetHandle | null = null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    widget = require("./clacko-status-widget").ClackoStatusWidget as WidgetHandle;
  } catch {
    return;
  }
  if (!widget) return;

  const push = (force = false) => {
    const props = currentProps();
    const key = `${props.status}|${props.title}|${props.detail}`;
    if (!force && key === lastKey) return;
    lastKey = key;
    try {
      widget!.updateSnapshot(props);
    } catch {
      // Widget updates are best-effort; the app keeps working without them.
    }
  };

  push(true);
  useSessionStore.subscribe(() => push());
  useConnectionStore.subscribe(() => push());
  useAgentActivityStore.subscribe(() => push());
  AppState.addEventListener("change", (state) => {
    if (state === "active") push(true);
  });
}
