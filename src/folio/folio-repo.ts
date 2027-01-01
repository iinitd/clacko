import type { WriterBackend } from "../backend";
import {
  diaryFolioManifest,
  diaryFolioPages,
  diaryFolioSkill,
} from "./templates/diary";
import { FOLIO_CLI_PATH, FOLIO_CLI_SCRIPT } from "./folio-cli";
import { renderStarterFolioFiles } from "./folio-template";

/** Visible folder at the workspace root where every standalone Folio lives. */
export const FOLIO_ROOT_DIR = "Folios";
const ITEMS_FILE = "items.json";
const MANIFEST_FILE = "folio.json";
const PREVIEW_DIR = "preview";

export interface FolioSummary {
  id: string;
  name: string;
}

export type FolioChrome = "full" | "pills";

export interface FolioManifest {
  id: string;
  name: string;
  /** full: covers the pill bar with a file-viewer-style header; pills: keeps the pill bar. */
  chrome: FolioChrome;
}

export interface FolioItem {
  id: string;
  version: number;
  [key: string]: unknown;
}

export interface FolioDirectoryEntry {
  name: string;
  path: string;
  kind: "file" | "directory";
}

export interface FolioBackend {
  listDirectory(cwd: string, path: string): Promise<FolioDirectoryEntry[]>;
  readText(cwd: string, path: string): Promise<string | null>;
  writeText(cwd: string, path: string, text: string): Promise<void>;
  makeDirectory(cwd: string, path: string): Promise<void>;
}

export interface FolioContext {
  backend: FolioBackend;
  cwd: string;
}

interface FolioItemsDocument {
  items: FolioItem[];
}

export function folioFolderRelative(folioId: string): string {
  return `${FOLIO_ROOT_DIR}/${validateFolioId(folioId)}`;
}

export function validateFolioId(raw: string): string {
  const id = String(raw ?? "").trim();
  if (!id) throw new Error("Folio id cannot be empty.");
  if (id.length > 80) throw new Error("Folio id is too long.");
  if (id === "." || id === "..") throw new Error("Folio id is not valid.");
  if (/[\\/:*?"<>|\u0000-\u001f]/.test(id)) {
    throw new Error("Folio id contains characters that cannot be used in a folder name.");
  }
  return id;
}

/** Folio storage over any connected backend's workspace filesystem. */
export function clientFolioContext(client: WriterBackend, cwd: string): FolioContext {
  return {
    cwd,
    backend: {
      listDirectory: async (root, path) => {
        const directory = await client.listDirectory(root, path);
        return directory.entries.map((entry) => ({
          name: entry.name,
          path: entry.path,
          kind: entry.kind,
        }));
      },
      readText: async (root, path) => {
        try {
          const file = await client.readFile(root, path);
          return new TextDecoder("utf-8").decode(file.bytes);
        } catch {
          return null;
        }
      },
      writeText: async (root, path, text) => {
        if (!client.writeTextFile) throw new Error("This connection cannot write files.");
        await client.writeTextFile(root, path, text);
      },
      makeDirectory: async (root, path) => {
        if (!client.createDirectory) return;
        try {
          await client.createDirectory(root, path);
        } catch (error) {
          // Some backends refuse an existing directory; treat that as done
          // when a subsequent write can still succeed.
          const message = error instanceof Error ? error.message : String(error);
          if (!/exist/i.test(message)) throw error;
        }
      },
    },
  };
}

async function readText(ctx: FolioContext, path: string): Promise<string | null> {
  return ctx.backend.readText(ctx.cwd, path);
}

async function writeText(ctx: FolioContext, path: string, text: string): Promise<void> {
  const slash = path.lastIndexOf("/");
  if (slash > 0) await ctx.backend.makeDirectory(ctx.cwd, path.slice(0, slash)).catch(() => {});
  await ctx.backend.writeText(ctx.cwd, path, text);
}

async function writeIfMissing(ctx: FolioContext, path: string, content: string): Promise<void> {
  if ((await readText(ctx, path)) !== null) return;
  await writeText(ctx, path, content);
}

function parseManifest(raw: string, fallbackId: string): FolioManifest | null {
  try {
    const parsed = JSON.parse(raw) as { id?: unknown; name?: unknown; chrome?: unknown };
    const id = typeof parsed.id === "string" && parsed.id.trim() ? parsed.id.trim() : fallbackId;
    const name = typeof parsed.name === "string" && parsed.name.trim() ? parsed.name.trim() : id;
    // Every Folio defaults to full-screen unless it explicitly declares pills.
    const chrome: FolioChrome = parsed.chrome === "pills" ? "pills" : "full";
    return { id, name, chrome };
  } catch {
    return null;
  }
}

export async function readFolioManifest(
  ctx: FolioContext,
  folioId: string,
): Promise<FolioManifest | null> {
  const id = validateFolioId(folioId);
  const raw = await readText(ctx, `${folioFolderRelative(id)}/${MANIFEST_FILE}`);
  if (!raw) return null;
  return parseManifest(raw, id);
}

export async function listFolios(ctx: FolioContext): Promise<FolioSummary[]> {
  let entries: FolioDirectoryEntry[] = [];
  try {
    entries = await ctx.backend.listDirectory(ctx.cwd, FOLIO_ROOT_DIR);
  } catch {
    return [];
  }
  const summaries: FolioSummary[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.kind !== "directory") continue;
    try {
      const id = validateFolioId(entry.name);
      const manifest = await readFolioManifest(ctx, id);
      if (!manifest) continue;
      summaries.push({ id, name: manifest.name });
    } catch {
      // Ignore folders that are not valid Folios.
    }
  }
  return summaries.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

interface FolioTemplate {
  manifest: FolioManifest;
  pages: Record<string, string>;
  skill: string;
}

const templates: Record<string, FolioTemplate> = {
  diary: {
    manifest: diaryFolioManifest,
    pages: diaryFolioPages,
    skill: diaryFolioSkill,
  },
};

/** Install a built-in Folio if it does not exist yet; never overwrite edited files. */
export async function installFolioTemplate(
  ctx: FolioContext,
  templateId: string,
): Promise<FolioManifest> {
  const template = templates[templateId];
  if (!template) throw new Error(`Unknown Folio template: ${templateId}`);
  const id = validateFolioId(template.manifest.id);
  const folder = folioFolderRelative(id);
  await ctx.backend.makeDirectory(ctx.cwd, `${folder}/${PREVIEW_DIR}`).catch(() => {});
  await writeIfMissing(ctx, `${folder}/${MANIFEST_FILE}`, `${JSON.stringify(template.manifest, null, 2)}\n`);
  await writeIfMissing(ctx, `${folder}/SKILL.md`, template.skill);
  await writeIfMissing(ctx, `${folder}/${ITEMS_FILE}`, `${JSON.stringify({ items: [] }, null, 2)}\n`);
  for (const [relative, content] of Object.entries(template.pages)) {
    await writeIfMissing(ctx, `${folder}/${PREVIEW_DIR}/${relative}`, content);
  }
  return template.manifest;
}

export async function installDiaryFolio(ctx: FolioContext): Promise<FolioManifest> {
  return installFolioTemplate(ctx, "diary");
}

/** Place/update the workspace CLI remote agents can run through their shell. */
export async function ensureFolioCli(ctx: FolioContext): Promise<void> {
  const current = await readText(ctx, FOLIO_CLI_PATH);
  if (current === FOLIO_CLI_SCRIPT) return;
  await writeText(ctx, FOLIO_CLI_PATH, FOLIO_CLI_SCRIPT);
}

/** Create a generic starter Folio an agent can then customize. */
export async function installStarterFolio(
  ctx: FolioContext,
  folioId: string,
  displayName: string,
): Promise<FolioManifest> {
  const id = validateFolioId(folioId);
  const name = String(displayName ?? "").trim() || id;
  if (await readFolioManifest(ctx, id)) {
    throw new Error(`Folio "${id}" already exists.`);
  }
  const files = renderStarterFolioFiles(id, name);
  for (const [relative, content] of Object.entries(files)) {
    await writeText(ctx, `${folioFolderRelative(id)}/${relative}`, content);
  }
  return { id, name, chrome: "full" };
}

// ---- Items: the single data API shared by the Folio page bridge and the agent tool ----

const itemQueues = new Map<string, Promise<unknown>>();

function queueKey(ctx: FolioContext, folioId: string): string {
  return `${ctx.cwd}\u0000${folioId}`;
}

function withFolioQueue<T>(ctx: FolioContext, folioId: string, task: () => Promise<T>): Promise<T> {
  const id = validateFolioId(folioId);
  const key = queueKey(ctx, id);
  const previous = itemQueues.get(key) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(task);
  itemQueues.set(key, run);
  void run
    .finally(() => {
      if (itemQueues.get(key) === run) itemQueues.delete(key);
    })
    .catch(() => {});
  return run;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeItem(raw: unknown): FolioItem | null {
  if (!isPlainObject(raw)) return null;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  if (!id) return null;
  const version = typeof raw.version === "number" && Number.isInteger(raw.version) && raw.version >= 1
    ? raw.version
    : 1;
  return { ...raw, id, version };
}

async function readItemsDocument(ctx: FolioContext, folioId: string): Promise<FolioItemsDocument> {
  const raw = await readText(ctx, `${folioFolderRelative(folioId)}/${ITEMS_FILE}`);
  if (!raw || !raw.trim()) return { items: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Folio items file is invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  const list = isPlainObject(parsed) && Array.isArray(parsed.items)
    ? parsed.items
    : Array.isArray(parsed)
      ? parsed
      : null;
  if (!list) throw new Error("Folio items file must contain an items array.");
  const items: FolioItem[] = [];
  for (const entry of list) {
    const item = normalizeItem(entry);
    if (item) items.push(item);
  }
  return { items };
}

async function writeItemsDocument(
  ctx: FolioContext,
  folioId: string,
  document: FolioItemsDocument,
): Promise<void> {
  await writeText(
    ctx,
    `${folioFolderRelative(folioId)}/${ITEMS_FILE}`,
    `${JSON.stringify({ items: document.items }, null, 2)}\n`,
  );
}

function validateVersion(version: unknown): number {
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    throw new Error("An item version is required for update and remove.");
  }
  return version;
}

export async function listFolioItems(ctx: FolioContext, folioId: string): Promise<FolioItem[]> {
  const id = validateFolioId(folioId);
  return withFolioQueue(ctx, id, async () => (await readItemsDocument(ctx, id)).items);
}

export async function getFolioItem(
  ctx: FolioContext,
  folioId: string,
  itemId: string,
): Promise<FolioItem | null> {
  const id = validateFolioId(folioId);
  const target = typeof itemId === "string" ? itemId.trim() : "";
  if (!target) throw new Error("An item id is required.");
  return withFolioQueue(ctx, id, async () => {
    const document = await readItemsDocument(ctx, id);
    return document.items.find((item) => item.id === target) ?? null;
  });
}

function itemIdFromInput(input: Record<string, unknown>): string {
  if (typeof input.id === "string" && input.id.trim()) return input.id.trim();
  return `item-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export async function createFolioItem(
  ctx: FolioContext,
  folioId: string,
  input: Record<string, unknown>,
): Promise<FolioItem> {
  const id = validateFolioId(folioId);
  if (!isPlainObject(input)) throw new Error("A Folio item must be an object.");
  return withFolioQueue(ctx, id, async () => {
    const document = await readItemsDocument(ctx, id);
    const itemId = itemIdFromInput(input);
    if (document.items.some((item) => item.id === itemId)) {
      throw new Error(`An item with id "${itemId}" already exists.`);
    }
    const item: FolioItem = { ...input, id: itemId, version: 1 };
    document.items.push(item);
    await writeItemsDocument(ctx, id, document);
    return item;
  });
}

export async function updateFolioItem(
  ctx: FolioContext,
  folioId: string,
  itemId: string,
  patch: Record<string, unknown>,
  version: number,
): Promise<FolioItem> {
  const id = validateFolioId(folioId);
  if (!isPlainObject(patch)) throw new Error("An item patch must be an object.");
  const target = typeof itemId === "string" ? itemId.trim() : "";
  if (!target) throw new Error("An item id is required.");
  const expectedVersion = validateVersion(version);
  return withFolioQueue(ctx, id, async () => {
    const document = await readItemsDocument(ctx, id);
    const index = document.items.findIndex((item) => item.id === target);
    if (index < 0) throw new Error(`Item "${target}" was not found.`);
    const current = document.items[index]!;
    if (current.version !== expectedVersion) {
      throw new Error(
        `Conflict: item "${target}" is at version ${current.version}, not ${expectedVersion}. Read it again and retry.`,
      );
    }
    const updated: FolioItem = {
      ...current,
      ...patch,
      id: current.id,
      version: current.version + 1,
    };
    document.items[index] = updated;
    await writeItemsDocument(ctx, id, document);
    return updated;
  });
}

export async function removeFolioItem(
  ctx: FolioContext,
  folioId: string,
  itemId: string,
  version: number,
): Promise<boolean> {
  const id = validateFolioId(folioId);
  const target = typeof itemId === "string" ? itemId.trim() : "";
  if (!target) throw new Error("An item id is required.");
  const expectedVersion = validateVersion(version);
  return withFolioQueue(ctx, id, async () => {
    const document = await readItemsDocument(ctx, id);
    const index = document.items.findIndex((item) => item.id === target);
    if (index < 0) throw new Error(`Item "${target}" was not found.`);
    const current = document.items[index]!;
    if (current.version !== expectedVersion) {
      throw new Error(
        `Conflict: item "${target}" is at version ${current.version}, not ${expectedVersion}. Read it again and retry.`,
      );
    }
    document.items.splice(index, 1);
    await writeItemsDocument(ctx, id, document);
    return true;
  });
}

/** Add seed items whose ids are missing; existing items are left untouched. */
export async function mergeFolioItems(
  ctx: FolioContext,
  folioId: string,
  seeds: FolioItem[],
): Promise<number> {
  const id = validateFolioId(folioId);
  return withFolioQueue(ctx, id, async () => {
    const document = await readItemsDocument(ctx, id);
    const existing = new Set(document.items.map((item) => item.id));
    let added = 0;
    for (const seed of seeds) {
      const item = normalizeItem(seed);
      if (!item || existing.has(item.id)) continue;
      document.items.push(item);
      existing.add(item.id);
      added += 1;
    }
    if (added > 0) await writeItemsDocument(ctx, id, document);
    return added;
  });
}
