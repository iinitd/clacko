import type { BackendAgentEntry, BackendWorkspaceEntry } from "../backend";
import { normalizeWorkspaceCwd } from "../stores/workspace-session-key";

/** Sidebar workspaces group a connection's sessions by their working directory. */
export interface DirectoryWorkspace {
  id: string | null;
  label: string;
  cwd: string;
  workspaceIds: string[];
  sessions: BackendAgentEntry[];
}

export function groupDirectoryWorkspaces(
  workspaces: BackendWorkspaceEntry[],
  sessions: BackendAgentEntry[],
): DirectoryWorkspace[] {
  const groups = new Map<string, DirectoryWorkspace>();
  const ensure = (cwd: string, id?: string, label?: string) => {
    const key = normalizeWorkspaceCwd(cwd);
    if (!key) return null;
    let entry = groups.get(key);
    if (!entry) {
      entry = { id: id ?? null, label: label || key.split(/[\\/]/).filter(Boolean).pop() || key,
        cwd: key, workspaceIds: [], sessions: [] };
      groups.set(key, entry);
    }
    if (id && !entry.workspaceIds.includes(id)) entry.workspaceIds.push(id);
    if (id && !entry.id) entry.id = id;
    return entry;
  };
  for (const workspace of workspaces) {
    ensure(workspace.workspaceDirectory || workspace.rootPath, workspace.id,
      workspace.title || workspace.name);
  }
  for (const entry of sessions) {
    if (entry.agent.archivedAt) continue;
    ensure(entry.agent.cwd, entry.agent.workspaceId)?.sessions.push(entry);
  }
  for (const entry of groups.values()) {
    entry.sessions.sort((a, b) => b.agent.updatedAt.localeCompare(a.agent.updatedAt));
  }
  return [...groups.values()];
}
