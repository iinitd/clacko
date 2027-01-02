import {
  copyAsync,
  getInfoAsync,
  makeDirectoryAsync,
  moveAsync,
  readAsStringAsync,
  readDirectoryAsync,
  writeAsStringAsync,
} from "expo-file-system/legacy";
import { fromByteArray, toByteArray } from "base64-js";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils";
import type { BackendDirectory, BackendDirectoryEntry, BackendFile } from "../types";
import { appCacheRoot, appDataRoot, appMemoryRoot, appSessionsRoot, appWorkspaceRoot } from "../../storage/app-paths";
import { ensureSyncedPathReady } from "../../storage/icloud-sync";
import { APP_DATA_FORMAT, APP_DATA_SCHEMA_VERSION } from "../../storage/schema";
import { extractPdfText } from "./pdf-text";
import { workspaceReadme } from "./workspace-readme";
import { resolveLanguage } from "../../i18n";
import { usePreferencesStore } from "../../stores/preferences-store";

const MAX_FILE_BYTES = 24 * 1024 * 1024;
const IGNORED_DIRECTORIES = new Set(["node_modules", ".git", ".expo", "Pods", "build", "dist", ".next"]);
const TEXT_EXTENSIONS = new Set([
  "md", "markdown", "mdx", "txt", "text", "html", "htm", "json", "jsonc", "yaml", "yml",
  "toml", "ini", "conf", "env", "csv", "log", "ts", "tsx", "js", "jsx", "mjs", "cjs",
  "py", "rs", "go", "java", "kt", "swift", "c", "h", "cpp", "cc", "cs", "rb", "php",
  "lua", "sh", "bash", "zsh", "sql", "xml", "graphql", "css", "scss", "less",
]);
const EBOOK_EXTENSIONS = new Set(["epub", "ibooks", "mobi", "azw", "azw3", "prc"]);
const PDF_EXTENSIONS = new Set(["pdf"]);
const ebookTextCache = new Map<string, string>();
let ebookCacheChars = 0;
// A full book can be several megabytes of Markdown. Keep a small, bounded
// in-memory cache so a grep over a shelf of books cannot exhaust the app.
const MAX_EBOOK_CACHE_CHARS = 8_000_000;
const MAX_EBOOK_ENTRY_CHARS = 4_000_000;
const EBOOK_CACHE_HEADER = "CLACKO-EBOOK-CACHE 1";
const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  ico: "image/x-icon",
  avif: "image/avif",
};

function extension(path: string): string {
  const dot = path.lastIndexOf(".");
  return dot >= 0 ? path.slice(dot + 1).toLowerCase() : "";
}

function normalizeRelative(path: string): string {
  const parts = path.replace(/\\/g, "/").split("/").filter((part) => part && part !== ".");
  if (parts.some((part) => part === "..")) throw new Error("Path escapes the local workspace.");
  return parts.join("/");
}

/**
 * The app's Documents directory is the local workspace root, shown as "Home".
 * Nothing outside it is reachable, and there is no folder above it to browse.
 */
export function localSandboxRoot(): string {
  return appWorkspaceRoot();
}

export function localWorkspaceRoot(): string {
  return appWorkspaceRoot();
}

function containsPath(base: string, value: string): boolean {
  return value === base || value.startsWith(`${base}/`);
}

export function normalizeLocalCwd(cwd: string | null | undefined): string {
  const root = localWorkspaceRoot();
  const value = cwd && cwd.trim() ? cwd.trim() : root;
  const normalizedValue = value.replace(/\/+$/, "");
  if (containsPath(root, normalizedValue)) return normalizedValue;
  return root;
}

/** Workspace path as stored on disk and in app state: relative to Documents. */
export function localRelativeCwd(cwd: string | null | undefined): string {
  const root = localWorkspaceRoot();
  const normalized = normalizeLocalCwd(cwd);
  if (!containsPath(root, normalized)) return "";
  return normalized === root ? "" : normalized.slice(root.length + 1);
}

export function resolveLocalRelativeCwd(relative: string | null | undefined): string {
  const root = localWorkspaceRoot();
  const normalized = normalizeRelative(relative ?? "");
  return normalized ? `${root}/${normalized}` : root;
}

export function resolveLocalPath(cwd: string, path: string): string {
  const base = normalizeLocalCwd(cwd);
  const relative = normalizeRelative(path);
  return relative ? `${base}/${relative}` : base;
}

function relativeEntryPath(path: string, name: string): string {
  const base = normalizeRelative(path);
  return base ? `${base}/${name}` : name;
}

const APP_DATA_MANIFEST = {
  format: APP_DATA_FORMAT,
  schemaVersion: APP_DATA_SCHEMA_VERSION,
};

let readmeChecked = false;

const WORKSPACE_DOC_NAME = "CLACKO.md";

interface WorkspaceDocMarker {
  file?: string;
  /** Hash of what was written, so an edited copy is recognised and left alone. */
  hash?: string;
}

function docHash(text: string): string {
  return bytesToHex(sha256(utf8ToBytes(text)));
}

async function readDocMarker(): Promise<WorkspaceDocMarker> {
  const raw = await readAsStringAsync(`${appDataRoot()}/workspace-readme.json`).catch(() => "");
  try {
    const parsed = JSON.parse(raw) as WorkspaceDocMarker;
    return { file: parsed.file, hash: parsed.hash };
  } catch {
    return {};
  }
}

async function writeDocMarker(marker: WorkspaceDocMarker): Promise<void> {
  await writeAsStringAsync(
    `${appDataRoot()}/workspace-readme.json`,
    JSON.stringify(marker),
  ).catch(() => {});
}

/**
 * Seeds CLACKO.md when the workspace has none. It never replaces an existing
 * file at launch: the only rewrites are the language refresh and the explicit
 * regeneration from Settings.
 */
export async function ensureWorkspaceReadme(root: string): Promise<void> {
  if (readmeChecked) return;
  readmeChecked = true;
  const target = `${root}/${WORKSPACE_DOC_NAME}`;
  const exists = await getInfoAsync(target).catch(() => ({ exists: false } as const));
  if (exists.exists) return;
  const content = workspaceReadme(resolveLanguage(usePreferencesStore.getState().language));
  await writeAsStringAsync(target, content).catch(() => {});
  await writeDocMarker({ file: WORKSPACE_DOC_NAME, hash: docHash(content) });
}

/**
 * Rewrites the document in the current language, but only while it still holds
 * what this app wrote. Called when the interface language changes.
 */
export async function refreshWorkspaceDocLanguage(): Promise<void> {
  const marker = await readDocMarker();
  if (marker.file !== WORKSPACE_DOC_NAME || !marker.hash) return;
  const root = localWorkspaceRoot();
  const current = await readAsStringAsync(`${root}/${WORKSPACE_DOC_NAME}`).catch(() => null);
  if (current === null || docHash(current) !== marker.hash) return;
  const content = workspaceReadme(resolveLanguage(usePreferencesStore.getState().language));
  await writeAsStringAsync(`${root}/${WORKSPACE_DOC_NAME}`, content).catch(() => {});
  await writeDocMarker({ file: WORKSPACE_DOC_NAME, hash: docHash(content) });
}

/** Writes CLACKO.md fresh, replacing whatever is there. */
export async function resetWorkspaceDoc(): Promise<void> {
  const root = localWorkspaceRoot();
  const content = workspaceReadme(resolveLanguage(usePreferencesStore.getState().language));
  await writeAsStringAsync(`${root}/${WORKSPACE_DOC_NAME}`, content);
  await writeDocMarker({ file: WORKSPACE_DOC_NAME, hash: docHash(content) });
}

export async function ensureLocalWorkspace(): Promise<string> {
  const root = localWorkspaceRoot();
  const appData = appDataRoot();
  const cache = appCacheRoot();
  await Promise.all([
    makeDirectoryAsync(root, { intermediates: true }),
    makeDirectoryAsync(appSessionsRoot(), { intermediates: true }),
    makeDirectoryAsync(`${appData}/personal`, { intermediates: true }),
    makeDirectoryAsync(appMemoryRoot(), { intermediates: true }),
    makeDirectoryAsync(`${appData}/config`, { intermediates: true }),
    makeDirectoryAsync(`${cache}/ebooks`, { intermediates: true }),
  ]);

  const manifestUri = `${appData}/manifest.json`;
  await writeAsStringAsync(
    manifestUri,
    JSON.stringify({ ...APP_DATA_MANIFEST, updatedAt: new Date().toISOString() }, null, 2),
  );

  const memoryUri = `${appMemoryRoot()}/MEMORY.md`;
  const memoryInfo = await getInfoAsync(memoryUri).catch(() => ({ exists: false } as const));
  if (!memoryInfo.exists) {
    await writeAsStringAsync(
      memoryUri,
      `# Memory\n\nDurable notes for the local workspace. This file stays outside the workspace, so the agent cannot read or edit it through file tools.\n`,
    );
  }

  await ensureWorkspaceReadme(root);
  return root;
}

export async function listLocalDirectory(cwd: string, path: string): Promise<BackendDirectory> {
  const requested = (cwd ?? "").trim().replace(/\/+$/, "");
  // Listing the workspace root is the first thing a launch does.
  if (!normalizeRelative(path)) void ensureWorkspaceReadme(localWorkspaceRoot());
  if (requested && !containsPath(localSandboxRoot(), requested)) {
    throw new Error("This folder is outside the app's local storage.");
  }
  const uri = resolveLocalPath(cwd, path);
  // `Documents/Inbox` is where iOS stages documents opened from other apps.
  // They are moved into the workspace on launch, so the staging folder must not
  // show up as a user file.
  const atWorkspaceRoot = uri.replace(/\/+$/, "") === localSandboxRoot();
  const names = (await readDirectoryAsync(uri)).filter((name) => {
    // `Inbox` is the folder iOS stages documents in when the app does not open
    // files in place; `.last-import` remembers the document the app was just
    // asked to open. Neither is user content.
    return !atWorkspaceRoot || (name !== "Inbox" && name !== ".last-import");
  });
  const entries: BackendDirectoryEntry[] = await Promise.all(
    names.map(async (name) => {
      const childUri = `${uri.replace(/\/+$/, "")}/${name}`;
      const info = await getInfoAsync(childUri);
      const kind = info.isDirectory ? "directory" : "file";
      return {
        name,
        path: relativeEntryPath(path, name),
        kind,
        size: kind === "file" && "size" in info ? info.size ?? 0 : 0,
        modifiedAt: "modificationTime" in info && info.modificationTime
          ? new Date(info.modificationTime * 1000).toISOString()
          : undefined,
      } satisfies BackendDirectoryEntry;
    }),
  );
  entries.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "directory" ? -1 : 1;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
  return { path: normalizeRelative(path), entries };
}

export async function readLocalFile(cwd: string, path: string): Promise<BackendFile> {
  const uri = resolveLocalPath(cwd, path);
  await ensureSyncedPathReady(uri);
  const info = await getInfoAsync(uri);
  if (!info.exists || info.isDirectory) throw new Error(`Not a file: ${path}`);
  const size = "size" in info ? info.size ?? 0 : 0;
  if (size > MAX_FILE_BYTES) throw new Error(`File is larger than ${MAX_FILE_BYTES} bytes.`);
  const base64 = await readAsStringAsync(uri, { encoding: "base64" });
  const bytes = toByteArray(base64);
  const ext = extension(path);
  const imageMime = IMAGE_MIME[ext];
  const kind = imageMime ? "image" : TEXT_EXTENSIONS.has(ext) ? "text" : "binary";
  const mime = imageMime ?? (kind === "text" ? "text/plain" : "application/octet-stream");
  return {
    bytes,
    mime,
    size: bytes.length,
    path: normalizeRelative(path),
    kind,
    modifiedAt: "modificationTime" in info && info.modificationTime
      ? new Date(info.modificationTime * 1000).toISOString()
      : new Date().toISOString(),
  };
}

export async function writeLocalFile(cwd: string, path: string, content: string): Promise<void> {
  const relative = normalizeRelative(path);
  if (!relative) throw new Error("A file path is required.");
  const uri = resolveLocalPath(cwd, relative);
  const slash = uri.lastIndexOf("/");
  const parent = slash > 0 ? uri.slice(0, slash) : "";
  if (parent) {
    const info = await getInfoAsync(parent);
    if (!info.exists) await makeDirectoryAsync(parent, { intermediates: true });
  }
  await writeAsStringAsync(uri, content);
}

export async function writeLocalText(cwd: string, path: string, text: string): Promise<void> {
  const relative = normalizeRelative(path);
  if (!relative) throw new Error("A file path is required.");
  const uri = resolveLocalPath(cwd, relative);
  const slash = uri.lastIndexOf("/");
  if (slash > 0) {
    const parent = uri.slice(0, slash);
    const info = await getInfoAsync(parent);
    if (!info.exists) await makeDirectoryAsync(parent, { intermediates: true });
  }
  await writeAsStringAsync(uri, text, { encoding: "utf8" });
}

export async function writeLocalBinary(cwd: string, path: string, bytes: Uint8Array): Promise<void> {
  const relative = normalizeRelative(path);
  if (!relative) throw new Error("A file path is required.");
  const uri = resolveLocalPath(cwd, relative);
  const slash = uri.lastIndexOf("/");
  const parent = slash > 0 ? uri.slice(0, slash) : "";
  if (parent) {
    const info = await getInfoAsync(parent);
    if (!info.exists) await makeDirectoryAsync(parent, { intermediates: true });
  }
  await writeAsStringAsync(uri, fromByteArray(bytes), { encoding: "base64" });
}

interface EntryTransferResult {
  from: string;
  to: string;
  directory: boolean;
  size: number;
}

async function transferLocalEntry(
  cwd: string,
  from: string,
  to: string,
  operation: "move" | "copy",
): Promise<EntryTransferResult> {
  const fromPath = normalizeRelative(from);
  const toPath = normalizeRelative(to);
  if (!fromPath) throw new Error("A source path is required.");
  const source = resolveLocalPath(cwd, fromPath);
  await ensureSyncedPathReady(source);
  const sourceInfo = await getInfoAsync(source);
  if (!sourceInfo.exists) throw new Error(`Not found: ${from}`);

  let target = resolveLocalPath(cwd, toPath);
  const requestedTarget = await getInfoAsync(target);
  if (requestedTarget.exists && requestedTarget.isDirectory) {
    // Copying/moving into a folder keeps the original name.
    const name = fromPath.split("/").pop() ?? fromPath;
    target = `${target}/${name}`;
  }
  if (sourceInfo.isDirectory && target.startsWith(`${source}/`)) {
    throw new Error("Cannot move a folder into itself.");
  }
  const targetInfo = await getInfoAsync(target);
  if (targetInfo.exists) throw new Error(`Destination already exists: ${to}`);

  const slash = target.lastIndexOf("/");
  const parent = slash > 0 ? target.slice(0, slash) : "";
  if (parent) {
    const parentInfo = await getInfoAsync(parent);
    if (!parentInfo.exists) await makeDirectoryAsync(parent, { intermediates: true });
  }

  if (operation === "move") await moveAsync({ from: source, to: target });
  else await copyAsync({ from: source, to: target });

  const targetStat = await getInfoAsync(target);
  return {
    from: fromPath,
    to: toPath,
    directory: Boolean(targetStat.isDirectory),
    size: "size" in targetStat ? targetStat.size ?? 0 : 0,
  };
}

export async function makeLocalDirectory(cwd: string, path: string): Promise<void> {
  const relative = normalizeRelative(path);
  if (!relative) throw new Error("A folder path is required.");
  const uri = resolveLocalPath(cwd, relative);
  const info = await getInfoAsync(uri);
  if (info.exists) throw new Error(`Already exists: ${path}`);
  await makeDirectoryAsync(uri, { intermediates: true });
}

/** Deletes by moving into the app-owned trash, outside the workspace. */
export async function trashLocalEntry(cwd: string, path: string): Promise<string> {
  const relative = normalizeRelative(path);
  if (!relative) throw new Error("A file or folder path is required.");
  const source = resolveLocalPath(cwd, relative);
  const info = await getInfoAsync(source);
  if (!info.exists) throw new Error(`Not found: ${path}`);
  const trash = `${appDataRoot()}/trash`;
  await makeDirectoryAsync(trash, { intermediates: true });
  const name = relative.split("/").pop() ?? "item";
  const target = `${trash}/${Date.now()}-${name}`;
  await moveAsync({ from: source, to: target });
  return target;
}

export function moveLocalEntry(cwd: string, from: string, to: string): Promise<EntryTransferResult> {
  return transferLocalEntry(cwd, from, to, "move");
}

export function copyLocalEntry(cwd: string, from: string, to: string): Promise<EntryTransferResult> {
  return transferLocalEntry(cwd, from, to, "copy");
}

export async function readLocalText(cwd: string, path: string): Promise<string> {
  const file = await readLocalFile(cwd, path);
  return new TextDecoder("utf-8").decode(file.bytes);
}

export async function walkLocalFiles(
  cwd: string,
  startPath = "",
  options: { maxFiles?: number } = {},
): Promise<Array<{ path: string; name: string }>> {
  const maxFiles = options.maxFiles ?? 2_000;
  const found: Array<{ path: string; name: string }> = [];
  async function walk(path: string): Promise<void> {
    if (found.length >= maxFiles) return;
    const directory = await listLocalDirectory(cwd, path);
    for (const entry of directory.entries) {
      if (found.length >= maxFiles) return;
      if (entry.kind === "directory") {
        if (IGNORED_DIRECTORIES.has(entry.name) || entry.name.startsWith(".")) continue;
        await walk(entry.path);
        continue;
      }
      const ext = extension(entry.name);
      if (TEXT_EXTENSIONS.has(ext) || EBOOK_EXTENSIONS.has(ext) || PDF_EXTENSIONS.has(ext)) {
        found.push({ path: entry.path, name: entry.name });
      }
    }
  }
  await walk(normalizeRelative(startPath));
  return found;
}

export function isTextPath(path: string): boolean {
  return TEXT_EXTENSIONS.has(extension(path));
}

export function isEbookPath(path: string): boolean {
  return EBOOK_EXTENSIONS.has(extension(path));
}

export function isPdfPath(path: string): boolean {
  return PDF_EXTENSIONS.has(extension(path));
}

/**
 * Text the agent can search: normal text files, plus text extracted from EPUB
 * and MOBI-family ebooks. Ebook conversion is cached by path and file metadata
 * so repeated grep calls do not re-parse the whole book.
 */
function ebookCacheUri(cwd: string, path: string, folder = "ebooks"): string {
  // Key by workspace-relative location so moving the container does not change
  // the cache key. The cache itself lives outside Documents and is disposable.
  const hash = bytesToHex(sha256(utf8ToBytes(`${localRelativeCwd(cwd)}\u0000${normalizeRelative(path)}`)));
  return `${appCacheRoot()}/${folder}/${hash}.md`;
}

async function readEbookCache(uri: string, size: number, modifiedAt: string): Promise<string | null> {
  const info = await getInfoAsync(uri);
  if (!info.exists) return null;
  const raw = await readAsStringAsync(uri);
  const split = raw.indexOf("\n\n");
  if (split < 0) return null;
  const header = raw.slice(0, split);
  if (!header.startsWith(EBOOK_CACHE_HEADER)) return null;
  if (!header.includes(`size=${size}`) || !header.includes(`mtime=${modifiedAt}`)) return null;
  return raw.slice(split + 2);
}

async function writeEbookCache(uri: string, size: number, modifiedAt: string, markdown: string): Promise<void> {
  const slash = uri.lastIndexOf("/");
  const parent = slash > 0 ? uri.slice(0, slash) : "";
  if (parent) {
    const info = await getInfoAsync(parent);
    if (!info.exists) await makeDirectoryAsync(parent, { intermediates: true });
  }
  await writeAsStringAsync(
    uri,
    `${EBOOK_CACHE_HEADER}\nsize=${size}\nmtime=${modifiedAt}\n\n${markdown}`,
  );
}

function cacheInMemory(key: string, markdown: string): void {
  if (markdown.length <= MAX_EBOOK_ENTRY_CHARS) {
    while (
      ebookTextCache.size > 0 &&
      ebookCacheChars + markdown.length > MAX_EBOOK_CACHE_CHARS
    ) {
      const oldest = ebookTextCache.keys().next().value;
      if (oldest === undefined) break;
      const removed = ebookTextCache.get(oldest);
      ebookTextCache.delete(oldest);
      ebookCacheChars -= removed?.length ?? 0;
    }
    ebookTextCache.set(key, markdown);
    ebookCacheChars += markdown.length;
  }
}

export async function readSearchableText(cwd: string, path: string): Promise<string> {
  if (isTextPath(path)) return readLocalText(cwd, path);
  const pdf = isPdfPath(path);
  if (!isEbookPath(path) && !pdf) return "";

  const file = await readLocalFile(cwd, path);
  const key = `${path}:${file.size}:${file.modifiedAt}`;
  const cached = ebookTextCache.get(key);
  if (cached !== undefined) return cached;

  const cacheUri = ebookCacheUri(cwd, path, pdf ? "pdfs" : "ebooks");
  const disk = await readEbookCache(cacheUri, file.size, file.modifiedAt).catch(() => null);
  if (disk !== null) {
    cacheInMemory(key, disk);
    return disk;
  }

  const ext = extension(path);
  let markdown: string;
  try {
    markdown = pdf
      ? await extractPdfText(fromByteArray(file.bytes))
      : ext === "epub" || ext === "ibooks"
        ? await (await import("@mdgate/epub")).toMarkdown(file.bytes)
        : await (await import("@mdgate/mobi")).toMarkdown(file.bytes);
  } catch (error) {
    // The model only sees the tool result; keep the real converter failure in
    // the Metro log so a device-only format problem can be diagnosed.
    console.log("[local] ebook conversion failed", {
      path,
      bytes: file.bytes.length,
      message: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
    });
    throw error;
  }
  await writeEbookCache(cacheUri, file.size, file.modifiedAt, markdown).catch(() => {});
  cacheInMemory(key, markdown);
  return markdown;
}
