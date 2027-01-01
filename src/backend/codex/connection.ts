import { Platform } from "react-native";
import { CodexBackend } from "./adapter";
import type { CodexConnectionOptions } from "./transport";

export type { CodexConnectionOptions } from "./transport";

/** Connect and validate a Codex app-server over WebSocket. */
export async function connectCodexServer(options: CodexConnectionOptions): Promise<CodexBackend> {
  if (Platform.OS === "web") {
    throw new Error(
      "Codex app-server rejects WebSocket connections from browsers (the Origin header is not allowed). Connect from the iOS or Android app, or put a proxy in front of Codex.",
    );
  }
  const backend = new CodexBackend({ ...options, reconnectEnabled: false });
  try {
    await backend.connect();
    backend.setReconnectEnabled(true);
    return backend;
  } catch (error) {
    await backend.close().catch(() => {});
    throw error;
  }
}
