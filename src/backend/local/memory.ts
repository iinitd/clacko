import {
  getInfoAsync,
  makeDirectoryAsync,
  moveAsync,
  readAsStringAsync,
  writeAsStringAsync,
} from "expo-file-system/legacy";
import { appDataRoot } from "../../storage/app-paths";
import { localRelativeCwd } from "./files";

const MAX_MEMORY_CHARS = 12_000;
const MAX_MEMORY_FILE_CHARS = 64_000;

export type MemoryScope = "workspace" | "global";

function memoryDirectory(): string {
  return `${appDataRoot()}/memory`;
}

function workspaceMemoryName(cwd: string): string {
  const relative = localRelativeCwd(cwd);
  return encodeURIComponent(relative || "Home");
}

function memoryFile(cwd: string, scope: MemoryScope): string {
  return scope === "global"
    ? `${memoryDirectory()}/MEMORY.md`
    : `${memoryDirectory()}/workspaces/${workspaceMemoryName(cwd)}.md`;
}

async function readMemoryFile(uri: string): Promise<string> {
  const info = await getInfoAsync(uri).catch(() => ({ exists: false } as const));
  if (!info.exists) return "";
  return readAsStringAsync(uri).catch(() => "");
}

/**
 * Memory shown to the agent at the start of every turn. It lives outside the
 * workspace, so the model only sees it here or through the `remember` tool.
 */
export async function readLocalMemory(cwd: string): Promise<string> {
  const [global, workspace] = await Promise.all([
    readMemoryFile(memoryFile(cwd, "global")),
    readMemoryFile(memoryFile(cwd, "workspace")),
  ]);
  const sections: string[] = [];
  if (global.trim()) sections.push(`Global memory:\n${global.trim()}`);
  if (workspace.trim()) {
    const relative = localRelativeCwd(cwd);
    sections.push(`Workspace memory (${relative || "Home"}):\n${workspace.trim()}`);
  }
  if (sections.length === 0) return "";
  return [
    "Use the remember tool to save durable preferences, decisions and facts.",
    ...sections,
  ].join("\n\n").slice(0, MAX_MEMORY_CHARS);
}

let memoryWriteQueue: Promise<unknown> = Promise.resolve();

export function appendLocalMemory(
  cwd: string,
  text: string,
  scope: MemoryScope = "workspace",
): Promise<string> {
  const operation = memoryWriteQueue.catch(() => {}).then(() => writeMemory(cwd, text, scope));
  memoryWriteQueue = operation.catch(() => {});
  return operation;
}

async function writeMemory(
  cwd: string,
  text: string,
  scope: MemoryScope,
): Promise<string> {
  const note = text.replace(/\s+/g, " ").trim();
  if (!note) throw new Error("Memory text is empty.");
  const uri = memoryFile(cwd, scope);
  const directory = uri.slice(0, uri.lastIndexOf("/"));
  const info = await getInfoAsync(directory).catch(() => ({ exists: false } as const));
  if (!info.exists) await makeDirectoryAsync(directory, { intermediates: true });

  let next = `${await readMemoryFile(uri)}- ${note}\n`;
  if (next.length > MAX_MEMORY_FILE_CHARS) {
    // Keep the newest notes instead of failing the tool forever. The first
    // line marks that older entries were dropped.
    next = `<!-- older memory truncated -->\n${next.slice(-MAX_MEMORY_FILE_CHARS)}`;
  }

  const temporary = `${uri}.tmp`;
  await writeAsStringAsync(temporary, next);
  await moveAsync({ from: temporary, to: uri });

  const relative = localRelativeCwd(cwd);
  return scope === "global"
    ? "Saved to global memory."
    : `Saved to memory for ${relative || "Home"}.`;
}
