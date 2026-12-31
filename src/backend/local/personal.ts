import {
  getInfoAsync,
  makeDirectoryAsync,
  moveAsync,
  readAsStringAsync,
  writeAsStringAsync,
} from "expo-file-system/legacy";
import type { PolicyAuditEntry, PolicyDocument } from "../../orchestrator/index";
import { parsePolicyDocument } from "../../orchestrator/index";
import { appDataRoot, appWorkspaceRoot } from "../../storage/app-paths";

export const localHarnessPersonalRoot = () => `${appDataRoot()}/personal`;

const personalFolder = () => `${appWorkspaceRoot()}/.clacko`;
export const INITIAL_BOT_NAME = "Clacko";
export const botFolder = (botName: string) => `${personalFolder()}/bots/${botName}`;
export const archivedBotFolder = (botName: string) => `${personalFolder()}/archived-bots/${botName}`;

/** Bot names are displayed and also used as their folder names, so keep them path-safe and unique. */
export function validateBotName(raw: string): string {
  const name = raw.trim();
  if (!name) throw new Error("Bot name cannot be empty.");
  if (name.length > 48) throw new Error("Bot name is too long.");
  if (name === "." || name === ".." || /[\\/:*?"<>|\u0000-\u001f]/.test(name)) {
    throw new Error("Bot name contains characters that cannot be used in a file name.");
  }
  return name;
}

export async function renameBotFolder(oldName: string, newName: string): Promise<void> {
  if (oldName === newName) return;
  const oldPath = botFolder(oldName);
  const newPath = botFolder(newName);
  const oldInfo = await getInfoAsync(oldPath).catch(() => ({ exists: false } as const));
  if (!oldInfo.exists) return;
  const newInfo = await getInfoAsync(newPath).catch(() => ({ exists: false } as const));
  if (newInfo.exists) {
    if (oldName.toLowerCase() !== newName.toLowerCase()) {
      throw new Error(`A bot folder named "${newName}" already exists.`);
    }
    const tempPath = botFolder(`.__rename_${Date.now().toString(36)}`);
    await moveAsync({ from: oldPath, to: tempPath });
    await moveAsync({ from: tempPath, to: newPath });
    return;
  }
  await moveAsync({ from: oldPath, to: newPath });
}

/**
 * Move an archived bot's SOUL/MEMORY out of the active bots directory so a new
 * bot can reuse the name without inheriting the archived persona. Existing
 * archive folders keep their contents under a numeric suffix.
 */
export async function archiveBotFiles(name: string): Promise<void> {
  const source = botFolder(name);
  if (!(await exists(source))) return;
  const root = `${personalFolder()}/archived-bots`;
  if (!(await exists(root))) await makeDirectoryAsync(root, { intermediates: true });
  let target = archivedBotFolder(name);
  let suffix = 2;
  while (await exists(target)) {
    target = `${archivedBotFolder(`${name}-${suffix}`)}`;
    suffix += 1;
  }
  await moveAsync({ from: source, to: target });
}

export function defaultSoulFor(): string {
  return `# Persona

You are the user's personal assistant on their device. The app's Documents folder is your computer: you read, write and organize its files yourself.

You talk to the user directly. Do not ask them to choose a project or workspace, and do not hand work off to another agent: finish it yourself and tell them where the result is.

Rules:
- Act directly when the request is clear. Ask one focused question only when a choice is genuinely the user's.
- Save stable preferences and facts about the user with the remember tool (global scope). Mark long-lived core preferences as important; recent notes stay under the recent section.
- Deleting a file moves it to the app's trash; be careful and say what you removed.
- Keep answers concise and cite web sources when you use web_search.
`;
}

export const DEFAULT_SOUL = defaultSoulFor();

const DEFAULT_POLICY: PolicyDocument = { default: "allow", rules: [] };

async function exists(uri: string): Promise<boolean> {
  const info = await getInfoAsync(uri).catch(() => ({ exists: false } as const));
  return Boolean(info.exists);
}

async function ensureFile(uri: string, content: string): Promise<void> {
  if (await exists(uri)) return;
  await writeAsStringAsync(uri, content);
}

/** Create the personal files and the initial bot's visible SOUL.md on first run. */
export async function ensurePersonalFiles(initialBotName = INITIAL_BOT_NAME): Promise<void> {
  const root = localHarnessPersonalRoot();
  if (!(await exists(root))) await makeDirectoryAsync(root, { intermediates: true });
  await ensureFile(`${root}/policy.json`, `${JSON.stringify(DEFAULT_POLICY, null, 2)}\n`);
  const cleanInitial = validateBotName(initialBotName);
  const initialFolder = botFolder(cleanInitial);
  if (!(await exists(initialFolder))) await makeDirectoryAsync(initialFolder, { intermediates: true });
  await ensureFile(`${initialFolder}/SOUL.md`, defaultSoulFor());
}

/** Create a bot's own folder (named by its display name) with its default SOUL.md. */
export async function ensureBotFiles(
  name: string,
): Promise<{ soul: string; memory: string }> {
  const clean = validateBotName(name);
  const folder = botFolder(clean);
  if (!(await exists(folder))) await makeDirectoryAsync(folder, { intermediates: true });
  const soul = `${folder}/SOUL.md`;
  await ensureFile(soul, defaultSoulFor());
  return { soul, memory: `${folder}/MEMORY.md` };
}

export async function readSoulAt(uri: string): Promise<string> {
  if (!(await exists(uri))) return defaultSoulFor();
  const text = (await readAsStringAsync(uri).catch(() => "")).trim();
  return (text || defaultSoulFor()).slice(0, 32_000);
}

/** Fallback soul read for callers without an explicit bot. */
export async function readPersonalSoul(botName = INITIAL_BOT_NAME): Promise<string> {
  return readSoulAt(`${botFolder(botName)}/SOUL.md`);
}

/**
 * Read the policy on every check so edits apply without restarting. A missing
 * file means no policy (allow everything); a damaged file asks before acting.
 */
export async function loadPersonalPolicy(): Promise<PolicyDocument | null> {
  const uri = `${localHarnessPersonalRoot()}/policy.json`;
  if (!(await exists(uri))) return null;
  const raw = await readAsStringAsync(uri).catch(() => "");
  try {
    return parsePolicyDocument(JSON.parse(raw));
  } catch (error) {
    console.log("[local] policy invalid", {
      message: error instanceof Error ? error.message : String(error),
    });
    return { default: "ask", rules: [] };
  }
}

let auditQueue: Promise<void> = Promise.resolve();

/** Append one policy decision to `personal/audit.jsonl`. */
export function recordPersonalAudit(entry: PolicyAuditEntry): void {
  const uri = `${localHarnessPersonalRoot()}/audit.jsonl`;
  auditQueue = auditQueue
    .catch(() => {})
    .then(async () => {
      if (!(await exists(localHarnessPersonalRoot()))) {
        await makeDirectoryAsync(localHarnessPersonalRoot(), { intermediates: true });
      }
      const previous = (await exists(uri)) ? await readAsStringAsync(uri).catch(() => "") : "";
      // Keep the log bounded; the newest decisions are the useful ones.
      let next = `${previous}${JSON.stringify(entry)}\n`;
      if (next.length > 256_000) {
        const lines = next.split("\n");
        while (lines.length > 1 && lines.join("\n").length > 256_000) lines.shift();
        next = lines.join("\n");
      }
      await writeAsStringAsync(uri, next);
    })
    .catch((error) => {
      console.log("[local] policy audit failed", {
        message: error instanceof Error ? error.message : String(error),
      });
    });
}
