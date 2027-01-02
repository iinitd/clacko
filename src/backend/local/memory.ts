import {
  getInfoAsync,
  makeDirectoryAsync,
  moveAsync,
  readAsStringAsync,
  writeAsStringAsync,
} from "../../storage/synced-fs";
import { appMemoryRoot } from "../../storage/app-paths";
import { ensureSyncedPathReady } from "../../storage/icloud-sync";
import { localRelativeCwd, localWorkspaceRoot } from "./files";
import { botFolder, INITIAL_BOT_NAME } from "./personal";

const MAX_MEMORY_CHARS = 12_000;
const MAX_MEMORY_FILE_CHARS = 64_000;
const IMPORTANT_HEADING = "## 重要";
const RECENT_HEADING = "## 记录";
const TRUNCATION_MARKER = "<!-- older memory truncated -->";
const OMITTED_PREFIX = "… older entries omitted\n";

export type MemoryScope = "workspace" | "global";

function memoryDirectory(): string {
  return appMemoryRoot();
}

function workspaceMemoryName(cwd: string): string {
  const relative = localRelativeCwd(cwd);
  return encodeURIComponent(relative || "Home");
}

/** Fallback memory file (the initial bot) for callers without an explicit bot. */
function globalMemoryFile(): string {
  return `${botFolder(INITIAL_BOT_NAME)}/MEMORY.md`;
}

function memoryFile(cwd: string, scope: MemoryScope): string {
  return scope === "global"
    ? globalMemoryFile()
    : `${memoryDirectory()}/workspaces/${workspaceMemoryName(cwd)}.md`;
}

async function readMemoryFile(uri: string): Promise<string> {
  await ensureSyncedPathReady(uri);
  const info = await getInfoAsync(uri).catch(() => ({ exists: false } as const));
  if (!info.exists) return "";
  return readAsStringAsync(uri).catch(() => "");
}

/** Keep the newest text, dropping a partial oldest line. */
function tailByLines(text: string, maxChars: number): { text: string; truncated: boolean } {
  const trimmed = text.trim();
  if (maxChars <= 0) return { text: "", truncated: trimmed.length > 0 };
  if (trimmed.length <= maxChars) return { text: trimmed, truncated: false };
  let tail = trimmed.slice(-maxChars);
  const firstBreak = tail.indexOf("\n");
  if (firstBreak >= 0 && firstBreak + 1 < tail.length) tail = tail.slice(firstBreak + 1);
  return { text: tail.trim(), truncated: true };
}

/** Split MEMORY.md into the important section and the recent-notes section. */
function splitMemoryDocument(raw: string): { important: string; recent: string } {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  let section: "important" | "recent" = "recent";
  const important: string[] = [];
  const recent: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^##\s*重要\s*$/.test(trimmed)) {
      section = "important";
      continue;
    }
    if (/^##\s*记录\s*$/.test(trimmed)) {
      section = "recent";
      continue;
    }
    if (trimmed === TRUNCATION_MARKER || !trimmed) continue;
    (section === "important" ? important : recent).push(line.trimEnd());
  }
  return { important: important.join("\n").trim(), recent: recent.join("\n").trim() };
}

function renderMemoryDocument(important: string, recent: string, droppedRecent: boolean): string {
  const imp = important.trim();
  const recentLines = [droppedRecent ? TRUNCATION_MARKER : "", recent.trim()].filter(Boolean);
  const blocks = [
    `${IMPORTANT_HEADING}${imp ? `\n${imp}` : ""}`,
    `${RECENT_HEADING}${recentLines.length ? `\n${recentLines.join("\n")}` : ""}`,
  ];
  return `${blocks.join("\n\n")}\n`;
}

/**
 * Memory shown to the agent at the start of every turn. The important section
 * is injected first; the remaining budget takes the newest recent entries.
 */
function buildGlobalMemoryInjection(raw: string, memoryPath = ".clacko/MEMORY.md"): string {
  const { important, recent } = splitMemoryDocument(raw);
  if (!important && !recent) return "";
  const instruction =
    `Use the remember tool to save durable preferences, decisions and facts. Set important=true for long-lived core preferences; full memory is at ${memoryPath}.`;
  let remaining = MAX_MEMORY_CHARS - instruction.length - 2;
  const parts: string[] = [];
  const addSection = (label: string, content: string): void => {
    const separator = parts.length > 0 ? 2 : 0;
    const available = remaining - separator - label.length;
    if (available <= 0) return;
    const fit = tailByLines(content, available);
    let body = fit.text;
    if (fit.truncated) {
      const fitWithNote = tailByLines(content, Math.max(0, available - OMITTED_PREFIX.length));
      body = fitWithNote.text ? `${OMITTED_PREFIX}${fitWithNote.text}` : fit.text;
    }
    if (!body) return;
    const section = `${label}${body}`;
    parts.push(section);
    remaining -= separator + section.length;
  };
  if (important) addSection(`${IMPORTANT_HEADING}\n`, important);
  if (recent) addSection(`${RECENT_HEADING}\n`, recent);
  if (parts.length === 0) return "";
  return `${instruction}\n\n${parts.join("\n\n")}`;
}

/** Read one bot's MEMORY.md and build the injected section. */
export async function readMemoryInjectionAt(uri: string): Promise<string> {
  const raw = await readMemoryFile(uri);
  if (!raw.trim()) return "";
  const root = localWorkspaceRoot();
  const label = uri.startsWith(`${root}/`) ? uri.slice(root.length + 1) : uri;
  return buildGlobalMemoryInjection(raw, label);
}

/** Fallback memory (initial bot) for callers that do not pass a bot path. */
export async function readLocalGlobalMemory(): Promise<string> {
  return readMemoryInjectionAt(globalMemoryFile());
}

export async function readLocalMemory(cwd: string): Promise<string> {
  const [global, workspace] = await Promise.all([
    readMemoryFile(memoryFile(cwd, "global")),
    readMemoryFile(memoryFile(cwd, "workspace")),
  ]);
  const sections: string[] = [];
  if (global.trim()) sections.push(buildGlobalMemoryInjection(global));
  if (workspace.trim()) {
    const relative = localRelativeCwd(cwd);
    sections.push(`Workspace memory (${relative || "Home"}):\n${workspace.trim()}`);
  }
  const nonEmpty = sections.filter(Boolean);
  if (nonEmpty.length === 0) return "";
  return nonEmpty.join("\n\n").slice(0, MAX_MEMORY_CHARS);
}

let memoryWriteQueue: Promise<unknown> = Promise.resolve();

function enqueueMemoryWrite(uri: string, text: string, important: boolean): Promise<void> {
  const operation = memoryWriteQueue
    .catch(() => {})
    .then(() => writeMemoryToFile(uri, text, important));
  memoryWriteQueue = operation.catch(() => {});
  return operation;
}

/** Append a note to an explicit MEMORY.md file (used by a bot's own memory). */
export async function appendMemoryAt(
  uri: string,
  text: string,
  important = false,
): Promise<string> {
  await enqueueMemoryWrite(uri, text, important);
  return important ? "Saved to important memory." : "Saved to memory.";
}

export function appendLocalMemory(
  cwd: string,
  text: string,
  scope: MemoryScope = "workspace",
  important = false,
): Promise<string> {
  const uri = memoryFile(cwd, scope);
  return enqueueMemoryWrite(uri, text, important).then(() => {
    const relative = localRelativeCwd(cwd);
    if (scope === "global") {
      return important ? "Saved to important global memory." : "Saved to global memory.";
    }
    return `Saved to memory for ${relative || "Home"}.`;
  });
}

function memoryTimestamp(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

async function writeMemoryToFile(
  uri: string,
  text: string,
  important: boolean,
): Promise<void> {
  const note = text.replace(/\s+/g, " ").trim();
  if (!note) throw new Error("Memory text is empty.");
  const directory = uri.slice(0, uri.lastIndexOf("/"));
  const info = await getInfoAsync(directory).catch(() => ({ exists: false } as const));
  if (!info.exists) await makeDirectoryAsync(directory, { intermediates: true });

  const doc = splitMemoryDocument(await readMemoryFile(uri));
  const line = `- [${memoryTimestamp()}] ${note}`;
  if (important) {
    doc.important = doc.important ? `${doc.important}\n${line}` : line;
  } else {
    doc.recent = doc.recent ? `${doc.recent}\n${line}` : line;
  }

  let rendered = renderMemoryDocument(doc.important, doc.recent, false);
  if (rendered.length > MAX_MEMORY_FILE_CHARS) {
    // Only the recent notes are trimmed. If the important section alone is
    // already over the cap, keep recent notes intact rather than losing them.
    const importantOnly = renderMemoryDocument(doc.important, "", false).length;
    if (importantOnly < MAX_MEMORY_FILE_CHARS) {
      let droppedRecent = false;
      while (doc.recent && renderMemoryDocument(doc.important, doc.recent, true).length > MAX_MEMORY_FILE_CHARS) {
        const lines = doc.recent.split("\n");
        if (lines.length <= 1) {
          doc.recent = "";
          break;
        }
        lines.shift();
        doc.recent = lines.join("\n");
        droppedRecent = true;
      }
      if (doc.recent) rendered = renderMemoryDocument(doc.important, doc.recent, droppedRecent);
      else rendered = renderMemoryDocument(doc.important, "", false);
    }
  }

  const temporary = `${uri}.tmp`;
  await writeAsStringAsync(temporary, rendered);
  await moveAsync({ from: temporary, to: uri });
}
