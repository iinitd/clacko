import type { ConnectionState, WriterBackend } from "../types";

export interface RemoteConnectionEntry {
  id: string;
  label: string;
  alias?: string;
  mode: string;
  client: WriterBackend;
  connectionState: ConnectionState;
  serverVersion?: string | null;
}

export interface RemoteConnectionSnapshot {
  connections: RemoteConnectionEntry[];
  savedConnections: Array<{ id: string; alias?: string; label?: string }>;
}

type SnapshotReader = () => RemoteConnectionSnapshot;

let readSnapshot: SnapshotReader | null = null;

/** Called by the connection store once so the local backend can reach remote clients. */
export function setRemoteConnectionSource(reader: SnapshotReader): void {
  readSnapshot = reader;
}

export function getRemoteConnectionSnapshot(): RemoteConnectionSnapshot {
  return readSnapshot?.() ?? { connections: [], savedConnections: [] };
}
