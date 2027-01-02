import {
  getInfoAsync,
  makeDirectoryAsync,
  moveAsync,
  readAsStringAsync,
  readDirectoryAsync,
  writeAsStringAsync,
} from "expo-file-system/legacy";
import type { PolicyAuditEntry, PolicyDocument } from "../../orchestrator/index";
import { parsePolicyDocument } from "../../orchestrator/index";
import { appDataRoot, appWorkspaceRoot } from "../../storage/app-paths";
import { ensureSyncedPathReady } from "../../storage/icloud-sync";
import { installDiaryFolio, mergeFolioItems, type FolioItem } from "../../folio/folio-repo";
import { createLocalFolioContext } from "./folio-fs";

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

/**
 * Remove the old bot-to-Canvas pointer: move any early bot-folder diary data
 * to the workspace-root `日记/` folder (left untouched as a backup), clear the
 * `canvas` field from bot.json, and leave the old `.clacko/canvases` files in
 * place. The visible data migration into Documents/Folios/diary/ happens once
 * in migrateLegacyDiaryFolio below.
 */
export async function migrateLegacyCanvas(name: string): Promise<void> {
  const clean = validateBotName(name);
  const folder = botFolder(clean);
  const workspaceRoot = appWorkspaceRoot();

  const oldData = `${folder}/日记`;
  const rootData = `${workspaceRoot}/日记`;
  try {
    if ((await exists(oldData)) && !(await exists(rootData))) {
      await moveAsync({ from: oldData, to: rootData });
    }
  } catch {
    // Data stays where it is if it cannot be moved; never delete it.
  }

  const botJson = `${folder}/bot.json`;
  if (!(await exists(botJson))) return;
  await ensureSyncedPathReady(botJson);
  const raw = await readAsStringAsync(botJson).catch(() => "");
  if (!raw) return;
  let parsed: Record<string, unknown>;
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    parsed = value as Record<string, unknown>;
  } catch {
    return;
  }
  if (!("canvas" in parsed)) return;
  const { canvas: _removed, ...rest } = parsed;
  await writeAsStringAsync(botJson, `${JSON.stringify(rest, null, 2)}\n`, { encoding: "utf8" });
}

function parseLegacyDiaryMarkdown(date: string, text: string): FolioItem {
  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  let title = "";
  const bodyLines: string[] = [];
  for (const line of lines) {
    if (!title && /^#\s+/.test(line)) {
      title = line.replace(/^#\s+/, "").trim();
      continue;
    }
    bodyLines.push(line);
  }
  const body = bodyLines.join("\n").trim();
  if (!title) title = body.split(/\n\s*\n/)[0]?.trim().slice(0, 24) || date;
  return { id: date, version: 1, date, title, body };
}

/**
 * One-time migration from the old Canvas layout to the independent Folio:
 * if the old diary canvas or its `日记/` markdown exists, install the built-in
 * diary Folio in Documents/Folios/diary/ and copy each `YYYY-MM-DD.md` entry
 * into items.json as an item. Old files are kept as a backup.
 */
export async function migrateLegacyDiaryFolio(): Promise<void> {
  const marker = `${appDataRoot()}/folio-migration.json`;
  if (await exists(marker)) return;
  const workspaceRoot = appWorkspaceRoot();
  const oldLibrary = `${workspaceRoot}/.clacko/canvases/diary`;
  const legacyData = `${workspaceRoot}/日记`;
  const hasOld = (await exists(oldLibrary)) || (await exists(legacyData));
  const folioCtx = createLocalFolioContext(workspaceRoot);
  if (hasOld) {
    try {
      await installDiaryFolio(folioCtx);
    } catch {
      // A damaged Folio folder should not block the connection.
      return;
    }
    if (await exists(legacyData)) {
      let names: string[] = [];
      try {
        names = await readDirectoryAsync(legacyData);
      } catch {
        names = [];
      }
      const items: FolioItem[] = [];
      for (const name of names) {
        const match = /^(\d{4}-\d{2}-\d{2})\.md$/i.exec(name);
        if (!match) continue;
        const date = match[1]!;
        const uri = `${legacyData}/${name}`;
        await ensureSyncedPathReady(uri);
        const text = await readAsStringAsync(uri).catch(() => "");
        if (!text.trim()) continue;
        items.push(parseLegacyDiaryMarkdown(date, text));
      }
      if (items.length > 0) {
        await mergeFolioItems(folioCtx, "diary", items).catch(() => {});
      }
    }
  }
  await writeAsStringAsync(
    marker,
    `${JSON.stringify({ migratedAt: new Date().toISOString() }, null, 2)}\n`,
    { encoding: "utf8" },
  ).catch(() => {});
}

export async function readSoulAt(uri: string): Promise<string> {
  if (!(await exists(uri))) return defaultSoulFor();
  await ensureSyncedPathReady(uri);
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
