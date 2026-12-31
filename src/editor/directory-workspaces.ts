import type { BackendAgentEntry, BackendWorkspaceEntry } from "../backend";
import { normalizeWorkspaceCwd } from "../stores/workspace-session-key";

/**
 * A row in the workspace list. For most backends one row is one directory; for
 * a backend with projects (Paseo), it is the project, so every checkout and
 * worktree of a repository lands under the same name instead of a row per task.
 */
export interface DirectoryWorkspace {
  id: string | null;
  label: string;
  cwd: string;
  /** Every directory the row covers; the open state may sit on any of them. */
  cwds: string[];
  workspaceIds: string[];
  sessions: BackendAgentEntry[];
}

export function groupDirectoryWorkspaces(
  workspaces: BackendWorkspaceEntry[],
  sessions: BackendAgentEntry[],
): DirectoryWorkspace[] {
  const groups = new Map<string, DirectoryWorkspace>();
  // Project rows collect their members so the open target can follow the newest
  // session once the sessions are known.
  const projects = new Map<string, { group: DirectoryWorkspace; members: BackendWorkspaceEntry[] }>();
  const projectOfWorkspaceId = new Map<string, string>();
  const projectOfCwd = new Map<string, string>();

  const directoryOf = (workspace: BackendWorkspaceEntry) =>
    normalizeWorkspaceCwd(workspace.workspaceDirectory || workspace.rootPath);
  // A project's own name is what the row should read; the workspace title is
  // the task ("Run tests for the codebase"), which is not a place.
  const labelOf = (workspace: BackendWorkspaceEntry) =>
    workspace.customName?.trim() ||
    workspace.displayName ||
    workspace.title ||
    workspace.name ||
    directoryOf(workspace);

  const ensure = (cwd: string, id?: string, label?: string) => {
    const key = normalizeWorkspaceCwd(cwd);
    if (!key) return null;
    let entry = groups.get(key);
    if (!entry) {
      entry = {
        id: id ?? null,
        label: label || key.split(/[\\/]/).filter(Boolean).pop() || key,
        cwd: key,
        cwds: [key],
        workspaceIds: [],
        sessions: [],
      };
      groups.set(key, entry);
    }
    if (id && !entry.workspaceIds.includes(id)) entry.workspaceIds.push(id);
    if (id && !entry.id) entry.id = id;
    return entry;
  };

  for (const workspace of workspaces) {
    const directory = directoryOf(workspace);
    if (!workspace.projectId || !directory) {
      ensure(directory, workspace.id, labelOf(workspace));
      continue;
    }
    const key = `project:${workspace.projectId}`;
    projectOfWorkspaceId.set(workspace.id, key);
    projectOfCwd.set(directory, key);
    let entry = projects.get(key);
    if (!entry) {
      entry = {
        group: {
          id: workspace.id,
          label: labelOf(workspace),
          cwd: directory,
          cwds: [],
          workspaceIds: [],
          sessions: [],
        },
        members: [],
      };
      projects.set(key, entry);
      groups.set(key, entry.group);
    }
    entry.members.push(workspace);
    if (!entry.group.workspaceIds.includes(workspace.id)) entry.group.workspaceIds.push(workspace.id);
    if (!entry.group.cwds.includes(directory)) entry.group.cwds.push(directory);
  }

  for (const entry of sessions) {
    if (entry.agent.archivedAt) continue;
    if (entry.agent.kind === "personal") continue;
    const project = (entry.agent.workspaceId
      ? projectOfWorkspaceId.get(entry.agent.workspaceId)
      : undefined) ?? projectOfCwd.get(normalizeWorkspaceCwd(entry.agent.cwd));
    const group = project ? groups.get(project) : ensure(entry.agent.cwd, entry.agent.workspaceId);
    group?.sessions.push(entry);
  }

  for (const entry of groups.values()) {
    entry.sessions.sort((a, b) => b.agent.updatedAt.localeCompare(a.agent.updatedAt));
  }

  for (const { group, members } of projects.values()) {
    // Open the workspace behind the newest session, so the project row restores
    // the work that was actually happening rather than always the first one.
    const newest = group.sessions[0]?.agent;
    const chosen = (newest
      ? members.find((member) => member.id === newest.workspaceId) ??
        members.find((member) => directoryOf(member) === normalizeWorkspaceCwd(newest.cwd))
      : undefined) ?? members[0];
    if (!chosen) continue;
    group.id = chosen.id;
    group.cwd = directoryOf(chosen) || group.cwd;
  }

  return [...groups.values()];
}
