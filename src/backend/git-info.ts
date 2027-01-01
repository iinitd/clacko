import type { BackendGitChange, BackendGitCommit, BackendGitInfo } from "./types";

export const GIT_LOG_SEPARATOR = "---CLACKO-GIT-LOG---";
export const GIT_DONE_MARKER = "---CLACKO-GIT-DONE---";

export function gitInfoCommand(): string {
  return `git status --porcelain=v1 -b 2>&1; printf '\\n${GIT_LOG_SEPARATOR}\\n'; git log --oneline -8 2>&1; printf '\\n${GIT_DONE_MARKER}\\n'`;
}

export function parseGitInfo(raw: string): BackendGitInfo | null {
  if (/not a git repository/i.test(raw)) return null;
  const [statusPart = "", logPart = ""] = raw.split(GIT_LOG_SEPARATOR);
  const changes: BackendGitChange[] = [];
  let branch = "HEAD";
  const lines = statusPart.replace(/\r\n/g, "\n").split("\n");
  for (const line of lines) {
    if (!line.trim()) continue;
    if (line.startsWith("## ")) {
      const rest = line.slice(3).trim();
      const noCommits = /^No commits yet on (.+)$/.exec(rest);
      if (noCommits) {
        branch = noCommits[1]!.trim();
      } else {
        branch = rest.split(/\.\.\.|\s/)[0] || "HEAD";
      }
      continue;
    }
    if (line.startsWith("fatal:") || line.startsWith("error:")) continue;
    const status = line.slice(0, 2).trim() || "?";
    const path = line.slice(3).trim();
    if (path) changes.push({ status, path });
  }
  const commits: BackendGitCommit[] = [];
  for (const line of logPart.replace(/\r\n/g, "\n").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed === GIT_DONE_MARKER) continue;
    if (trimmed.startsWith("fatal:") || trimmed.startsWith("error:")) continue;
    const space = trimmed.indexOf(" ");
    const hash = space > 0 ? trimmed.slice(0, space) : trimmed;
    const subject = space > 0 ? trimmed.slice(space + 1) : "";
    if (hash) commits.push({ hash, subject });
    if (commits.length >= 8) break;
  }
  return { branch, changes, commits };
}
