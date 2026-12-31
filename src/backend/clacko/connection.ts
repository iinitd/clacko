import { ClackoBackend, type ClackoConnectionOptions } from "./adapter";

export type { ClackoConnectionOptions } from "./adapter";

/** Connect and validate a Clacko CLI daemon before exposing it to the writer. */
export async function connectClackoDaemon(options: ClackoConnectionOptions): Promise<ClackoBackend> {
  const backend = new ClackoBackend(options);
  try {
    await backend.connect();
    backend.setReconnectEnabled(true);
    return backend;
  } catch (error) {
    await backend.close().catch(() => {});
    throw error;
  }
}
