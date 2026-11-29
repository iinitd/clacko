import { getInfoAsync, readAsStringAsync } from "expo-file-system/legacy";
import { localRelativeCwd, localSandboxRoot, normalizeLocalCwd } from "./files";

// A project's own conventions are worth more than the base prompt, but a
// pathological file must not crowd out the conversation.
const MAX_INSTRUCTIONS_CHARS = 32_000;

async function readFile(uri: string): Promise<string> {
  const info = await getInfoAsync(uri).catch(() => ({ exists: false } as const));
  if (!info.exists) return "";
  const text = await readAsStringAsync(uri).catch(() => "");
  return text.trim();
}

/**
 * Instructions the workspace keeps for agents, in the same spirit as OpenCode's
 * `AGENTS.md`. Every folder between the workspace root and the session's folder
 * can carry one: the root describes the project, a subfolder describes the
 * workspace opened inside it. Outer files come first, so the most specific rules
 * are read last. Read every turn, so editing a file applies to the next message.
 */
export async function readLocalInstructions(cwd: string): Promise<string> {
  const sessionCwd = normalizeLocalCwd(cwd);
  const root = localSandboxRoot();
  const relative = localRelativeCwd(sessionCwd);

  // Root first, then each folder down to the session's own.
  const segments = relative ? relative.split("/") : [];
  const folders = [root];
  let current = root;
  for (const segment of segments) {
    current = `${current}/${segment}`;
    folders.push(current);
  }

  const parts: string[] = [];
  for (const folder of folders) {
    const text = await readFile(`${folder}/AGENTS.md`);
    if (!text) continue;
    const label = folder === root ? "workspace root" : folder.slice(root.length + 1);
    parts.push(`## AGENTS.md (${label})\n\n${text}`);
  }

  const joined = parts.join("\n\n");
  if (!joined) return "";
  return joined.length > MAX_INSTRUCTIONS_CHARS
    ? `${joined.slice(0, MAX_INSTRUCTIONS_CHARS)}\n\n… truncated`
    : joined;
}
