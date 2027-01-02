import { Platform } from "react-native";
import { DshBackend } from "./adapter";
import type { DshConnectionOptions } from "./transport";

export type { DshConnectionOptions } from "./transport";

/** Connect and validate a DeepSeek Harness daemon over WebSocket. */
export async function connectDshServer(options: DshConnectionOptions): Promise<DshBackend> {
  if (Platform.OS === "web") {
    throw new Error(
      "DeepSeek Harness daemon connections are intended for the iOS or Android app. Use a native Clacko build to connect directly.",
    );
  }
  const backend = new DshBackend({ ...options, reconnectEnabled: false });
  try {
    await backend.connect();
    backend.setReconnectEnabled(true);
    return backend;
  } catch (error) {
    await backend.close().catch(() => {});
    throw error;
  }
}
