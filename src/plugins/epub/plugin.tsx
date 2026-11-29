import { registerPlugin } from "../registry";
import type { PreviewPlugin } from "../types";
import { EpubReader } from "../../editor/EpubReader";

function extname(path: string): string {
  const dot = path.lastIndexOf(".");
  return dot >= 0 ? path.slice(dot).toLowerCase() : "";
}

/**
 * EPUB files open in a real reader (epub.js) rather than the Markdown editor, so
 * the book keeps its own layout. Kindle formats still go through the text
 * conversion, which is the only thing available for those containers.
 */
export const epubPlugin: PreviewPlugin = {
  kind: "preview",
  id: "epub",
  title: "Book",
  scope: "file",
  capabilities: { editable: false },

  match: (file) => (extname(file.path) === ".epub" ? 220 : false),

  open: async (context, target) => {
    const path = typeof target.path === "string" ? target.path : null;
    if (!context.cwd || !path) return false;
    return context.openDocument(path);
  },

  Renderer: EpubReader,
};

registerPlugin(epubPlugin);
