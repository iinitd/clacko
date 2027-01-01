// Shared workspace-document loader. Extracted from FileTree so plugins can
// call it without importing a UI component (and without creating a circular
// dependency: plugins → FileTree → plugins).
//
// This is intentionally plugin-neutral: it looks at the file content, routes
// through the plugin registry to pick the right renderer (markdown vs
// lark-working-copy), and publishes the result to `editor-store` +
// `content-store`. Both plugins reuse this because their open paths are
// identical today — the difference lives in capability flags, not in the
// loader.

import { readWorkspaceTextFile, useFilesStore } from "../stores/files-store";
import { useEditorStore } from "../stores/editor-store";
import { useContentStore } from "../content/content-store";
import { usePreferencesStore } from "../stores/preferences-store";
import { useConnectionStore } from "../stores/connection-store";
import { useSessionStore } from "../stores/session-store";
import { fileContentToHtml, htmlFileToHtml } from "./file-content";
// Import directly from the registry module, not from the plugins barrel, to
// break a module cycle: barrel -> lark-working-copy/plugin -> open-document
// -> barrel. During the barrel's first evaluation, the lark plugin triggers
// this file's load; if we re-entered the barrel here, previewPluginForFile
// would resolve to `undefined` and plugin dispatch would silently break for
// every file open (including the lark working copy preview).
import { previewPluginForFile } from "../plugins/registry";
import {
  resolveDocumentImages,
  resolveDocumentImagePatches,
  placeholderDocumentImages,
  hasImageMarkers,
  documentAssetPaths,
  invalidateDocumentAssetCache,
  bytesToBase64,
} from "./resolve-doc-images";
import { isNative } from "../constants/platform";
import { IMAGE_EXTS, NATIVE_IMAGE_EXTS } from "./image-formats";

const EPUB_EXTS = new Set([".epub", ".ibooks"]);
const MOBI_EXTS = new Set([".mobi", ".azw", ".azw3", ".prc"]);

function isEpubPath(path: string): boolean {
  return EPUB_EXTS.has(extname(path));
}

function isMobiPath(path: string): boolean {
  return MOBI_EXTS.has(extname(path));
}

function ebookMarkdownToHtml(path: string, markdown: string): string {
  const preview = markdown.length > 400_000
    ? `${markdown.slice(0, 400_000)}\n\n… truncated for preview`
    : markdown;
  return fileContentToHtml(`${path}.md`, preview);
}

function basename(path: string): string {
  const parts = path.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

function extname(path: string): string {
  const dot = path.lastIndexOf(".");
  return dot >= 0 ? path.slice(dot).toLowerCase() : "";
}

function isImagePath(path: string): boolean {
  return IMAGE_EXTS.has(extname(path));
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Read an image's pixel size without decoding the whole file. The editor page
 * needs the ratio up front: a bare `height:auto` is only as reliable as the
 * container around it, and an image opened as a document must not be stretched
 * to whatever height the WebView happens to have.
 */
function imageSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(16);
    const height = view.getUint32(20);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) { offset += 1; continue; }
      const marker = bytes[offset + 1]!;
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
      const length = (bytes[offset + 2]! << 8) | bytes[offset + 3]!;
      if (length < 2) break;
      // SOF0-SOF15, except DHT (C4), JPG (C8) and DAC (CC).
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const height = (bytes[offset + 5]! << 8) | bytes[offset + 6]!;
        const width = (bytes[offset + 7]! << 8) | bytes[offset + 8]!;
        return width > 0 && height > 0 ? { width, height } : null;
      }
      offset += 2 + length;
    }
  }
  return null;
}

function imageFileToHtml(path: string, dataUrl: string, size: { width: number; height: number } | null): string {
  const name = basename(path);
  // `aspect-ratio` pins the box to the source pixels and `object-fit: contain`
  // keeps the picture inside it. Together they make a stretched preview
  // impossible even if a stylesheet gives the image a fixed height.
  const ratio = size ? `aspect-ratio:${size.width}/${size.height};object-fit:contain;` : "";
  return `<div style="display:flex;flex-direction:column;align-items:center;gap:12px;padding:16px;"><img src="${escapeHtml(dataUrl)}" alt="${escapeHtml(name)}" style="display:block;width:100%;max-width:100%;height:auto;${ratio}border-radius:12px;" /><div style="font-size:13px;color:var(--clacko-caption,#64748b);word-break:break-all;text-align:center;">${escapeHtml(name)}</div></div>`;
}

// Load a workspace file into the editor and remember it as the last-opened
// document for this cwd. Shared by the file tree, plugin `open()` entry
// points, and the auto-open-on-connect logic. Returns true on success.
export async function openWorkspaceDocument(
  cwd: string,
  path: string,
  options?: { isCurrent?: () => boolean },
): Promise<boolean> {
  const client = useConnectionStore.getState().client;
  const generation = useSessionStore.getState()._restoreGeneration;
  const contextIsCurrent = options?.isCurrent ?? (() =>
    useFilesStore.getState().cwd === cwd && useConnectionStore.getState().client === client);
  const isCurrent = () => useSessionStore.getState()._restoreGeneration === generation && contextIsCurrent();

  if (isEpubPath(path)) {
    if (!client) throw new Error("Not connected to backend");
    useEditorStore.getState().openDocument(path, basename(path), "", false);
    useContentStore.getState().openFile(path, "epub");
    usePreferencesStore.getState().setLastDocument(cwd, path);
    usePreferencesStore.getState().clearLastFolio(cwd);
    return true;
  }

  if (isMobiPath(path)) {
    if (!client) throw new Error("Not connected to backend");
    const file = await client.readFile(cwd, path);
    if (!isCurrent()) return false;
    if (file.size > 24 * 1024 * 1024) {
      throw new Error("This ebook is larger than the 24 MB preview limit.");
    }
    const markdown = await (await import("@mdgate/mobi")).toMarkdown(file.bytes);
    if (!isCurrent()) return false;
    const html = ebookMarkdownToHtml(path, markdown);
    useEditorStore.getState().openDocument(path, basename(path), html, false);
    useContentStore.getState().openFile(path, "markdown");
    usePreferencesStore.getState().setLastDocument(cwd, path);
    usePreferencesStore.getState().clearLastFolio(cwd);
    return true;
  }

  if (extname(path) === ".pdf") {
    if (!client) throw new Error("Not connected to backend");
    useEditorStore.getState().openDocument(path, basename(path), "", false);
    useContentStore.getState().openFile(path, "pdf");
    usePreferencesStore.getState().setLastDocument(cwd, path);
    usePreferencesStore.getState().clearLastFolio(cwd);
    return true;
  }

  if (isImagePath(path)) {
    if (!client) throw new Error("Not connected to backend");
    // The native viewer reads the picture itself, so opening one does not wait
    // for its bytes to travel through a base64 string and the document HTML.
    // Switching between images therefore shows the viewer (and a spinner) at
    // once, with the picture arriving after.
    if (NATIVE_IMAGE_EXTS.has(extname(path))) {
      useEditorStore.getState().openDocument(path, basename(path), "", false);
      useContentStore.getState().openFile(path, "image");
      usePreferencesStore.getState().setLastDocument(cwd, path);
    usePreferencesStore.getState().clearLastFolio(cwd);
      return true;
    }
    // SVG and desktop formats only a WebView draws: keep the document path.
    const file = await client.readFile(cwd, path);
    if (!isCurrent()) return false;
    const mime = file.mime || "image/png";
    const base64 = await bytesToBase64(file.bytes);
    if (!isCurrent()) return false;
    const dataUrl = base64.startsWith("data:") ? base64 : `data:${mime};base64,${base64}`;
    const html = imageFileToHtml(path, dataUrl, imageSize(file.bytes));
    useEditorStore.getState().openDocument(path, basename(path), html, false);
    useContentStore.getState().openFile(path, "markdown");
    usePreferencesStore.getState().setLastDocument(cwd, path);
    usePreferencesStore.getState().clearLastFolio(cwd);
    return true;
  }

  const raw = await readWorkspaceTextFile(cwd, path);
  // Reading can finish after the user switches workspaces. In that case the
  // caller's newer document owns the shared editor/content stores.
  if (!isCurrent()) return false;

  if (/\.[Hh][Tt][Mm][Ll]?$/.test(path)) {
    const store = useEditorStore.getState();
    // HTML opens on its source (a page-sized document is the slow thing to
    // render), with the header toggle switching to the framed preview.
    store.openDocument(path, basename(path), fileContentToHtml(path, raw), false);
    store.setSourceText(raw);
    store.setDocumentView("source");
    useContentStore.getState().openFile(path, "markdown");
    usePreferencesStore.getState().setLastDocument(cwd, path);
    usePreferencesStore.getState().clearLastFolio(cwd);
    return true;
  }

  const baseHtml = fileContentToHtml(path, raw);
  // Route through the plugin registry so markdown vs. lark-working-copy
  // selection has one source of truth. The lark plugin wins when its match
  // returns a higher score (file has `destination:` frontmatter + custom
  // block ids); otherwise markdown handles anything with a known extension.
  const plugin = previewPluginForFile({ path, raw });
  const pluginId = plugin?.id ?? "markdown";
  const editable = plugin?.capabilities?.editable ?? true;
  if (!hasImageMarkers(baseHtml)) {
    // Opening resets the document slice, so the source text is set afterwards.
    // It is what the source editor saves and the baseline a save compares
    // against to notice that the file moved on.
    const store = useEditorStore.getState();
    store.openDocument(path, basename(path), baseHtml, editable);
    store.setSourceText(raw);
    useContentStore.getState().openFile(path, pluginId);
    usePreferencesStore.getState().setLastDocument(cwd, path);
    usePreferencesStore.getState().clearLastFolio(cwd);
    return true;
  }
  const store = useEditorStore.getState();
  store.openDocument(path, basename(path), placeholderDocumentImages(baseHtml), editable);
  store.setSourceText(raw);
  useContentStore.getState().openFile(path, pluginId);
  usePreferencesStore.getState().setLastDocument(cwd, path);
    usePreferencesStore.getState().clearLastFolio(cwd);
  // Reopening a document must never reuse an asset that changed while the
  // document was closed. Live changes are handled by useWatchOpenFile.
  invalidateDocumentAssetCache(cwd, documentAssetPaths(baseHtml, cwd));
  void (async () => {
    const resolved = isNative
      ? await resolveDocumentImagePatches(cwd, baseHtml, async (patch) => {
          if (!isCurrent()) return;
          const store = useEditorStore.getState();
          if (store.documentPath !== path) return;
          store.applyNativeAssetPatch?.(patch);
        })
      : await resolveDocumentImages(cwd, baseHtml);
    if (!isCurrent()) return;
    const store = useEditorStore.getState();
    if (store.documentPath === path) {
      if (isNative) store.setContent(resolved);
      else store.reloadContent(resolved);
    }
  })();
  return true;
}
