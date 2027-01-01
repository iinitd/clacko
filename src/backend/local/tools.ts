import { tool, zodSchema } from "ai";
import { z } from "zod";
import {
  copyLocalEntry,
  isEbookPath,
  isPdfPath,
  isTextPath,
  listLocalDirectory,
  makeLocalDirectory,
  readLocalText,
  moveLocalEntry,
  readSearchableText,
  trashLocalEntry,
  walkLocalFiles,
  writeLocalFile,
} from "./files";
import { appendLocalMemory } from "./memory";
import { searchWebKeyless } from "./web-search";
import {
  createFolioItem,
  getFolioItem,
  installStarterFolio,
  listFolioItems,
  removeFolioItem,
  updateFolioItem,
} from "../../folio/folio-repo";
import { createLocalFolioContext } from "./folio-fs";

const MAX_READ_CHARS = 120_000;
const MAX_READ_SLICE = 40_000;
const MAX_GREP_RESULTS = 80;
const MAX_WEB_TEXT = 20_000;

/**
 * Tool failures are handed back to the model as tool output, so they carry a
 * next step instead of only the raw exception.
 */
async function attemptText(work: () => Promise<string>, hint: string): Promise<string> {
  try {
    return await work();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `${message}\n\n${hint}`;
  }
}

function clip(value: string, max = MAX_READ_CHARS): string {
  return value.length > max
    ? `${value.slice(0, max)}\n\n… truncated, ${value.length - max} more characters`
    : value;
}

export function createLocalTools(options: {
  cwd: string;
  /** Asks the reader something; resolves with the chosen option, or null. */
  askUser?: (question: string, options: string[]) => Promise<string | null>;
  kind?: "personal" | "workspace";
  /** Policy check for mutating file tools; returns a refusal message or null. */
  authorize?: (action: string, detail?: string) => Promise<string | null>;
  /** Write to the active bot's memory file instead of the default global one. */
  appendMemory?: (text: string, scope: "workspace" | "global", important: boolean) => Promise<string>;
  extraTools?: Record<string, unknown>;
}) {
  const {
    cwd,
    askUser,
    kind = "workspace",
    authorize,
    appendMemory,
    extraTools,
  } = options;
  const folioCtx = createLocalFolioContext(cwd);
  const checkPolicy = async (action: string, detail?: string): Promise<string | null> => {
    if (!authorize) return null;
    try {
      return await authorize(action, detail);
    } catch (error) {
      return `Blocked: ${error instanceof Error ? error.message : String(error)}`;
    }
  };

  const tools = {
    show_html: tool({
      description:
        "Render a self-contained HTML snippet as a rich visual card in the chat: charts, dashboards, comparison tables, diagrams, styled layouts. Use inline CSS and inline SVG only. No JavaScript, iframes, forms, external images/fonts/scripts or network URLs. Keep it compact (under ~520px tall); content must be readable on phone width. Optional height sets the initial frame height.",
      inputSchema: zodSchema(
        z.object({
          title: z.string().optional().describe("Short card title for accessibility."),
          html: z.string().describe("HTML fragment (inline CSS/SVG only)."),
          height: z.number().min(80).max(560).optional().describe("Initial height in px; auto-measured after render."),
        }),
      ),
      execute: async ({ title }) =>
        `HTML card${title ? ` "${title}"` : ""} is visible to the user. Do not repeat its content; respond briefly or wait for their reaction.`,
    }),

    ask_user: tool({
      description:
        "Ask the reader a question and wait for their answer. Use it only when a decision is genuinely theirs to make. The answer comes back as the chosen option; if they dismiss it, nothing is chosen.",
      inputSchema: zodSchema(
        z.object({
          question: z.string().describe("The question to show the reader."),
          options: z
            .array(z.string())
            .min(1)
            .max(6)
            .describe("Choices to offer, as short labels."),
        }),
      ),
      execute: async ({ question, options }) => {
        if (!askUser) return "The reader cannot be asked anything right now.";
        const answer = await askUser(question, options);
        return answer === null ? "The reader dismissed the question." : `The reader chose: ${answer}`;
      },
    }),

    read_file: tool({
      description:
        "Read a text file, an EPUB/MOBI ebook, or a PDF in the local workspace. Ebooks are converted to Markdown and PDFs to plain text. Paths are relative to the workspace root. Large files are read in slices: the result names the total length and the offset to continue from.",
      inputSchema: zodSchema(
        z.object({
          path: z.string().describe("Workspace-relative file path."),
          offset: z.number().int().min(0).optional().describe("Character offset to start from. Defaults to 0."),
          limit: z
            .number()
            .int()
            .min(1)
            .max(MAX_READ_CHARS)
            .optional()
            .describe(`Characters to return. Defaults to ${MAX_READ_SLICE}.`),
        }),
      ),
      execute: async ({ path, offset, limit }) => {
        if (!isTextPath(path) && !isEbookPath(path) && !isPdfPath(path)) {
          return `Not a text, ebook, or PDF file: ${path}. Use list_directory to find the exact name, or move_file to rename a binary file.`;
        }
        // A failed read must not look like file content. Formatting the error
        // as text told the model the file was readable and made it retry with
        // different limits instead of reporting what actually went wrong.
        let text: string;
        try {
          text = await readSearchableText(cwd, path);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          console.log("[local] read failed", { path, message });
          return `Could not read ${path}: ${message}`;
        }
        if (!text && (isEbookPath(path) || isPdfPath(path))) {
          return `No text could be extracted from ${path}. The file opened, but it may be image-only or fixed-layout.`;
        }
        const start = offset ?? 0;
        const size = limit ?? MAX_READ_SLICE;
        if (start >= text.length && text.length > 0) {
          return `Offset ${start} is past the end of ${path} (${text.length} characters).`;
        }
        const slice = text.slice(start, start + size);
        const end = start + slice.length;
        const more = end < text.length
          ? `\n\n… ${text.length - end} characters remain. Call read_file again with offset=${end}.`
          : "";
        return `File: ${path} (${text.length} characters, showing ${start}-${end})\n\n${slice}${more}`;
      },
    }),

    write_file: tool({
      description:
        "Create or replace a UTF-8 text file in the local workspace. Use this for new files or full rewrites.",
      inputSchema: zodSchema(
        z.object({
          path: z.string().describe("Workspace-relative file path."),
          content: z.string().describe("Complete file content."),
        }),
      ),
      execute: async ({ path, content }) => {
        const denied = await checkPolicy("write_file", path);
        if (denied) return denied;
        return attemptText(async () => {
          await writeLocalFile(cwd, path, content);
          return `Wrote ${path} (${content.length} characters).`;
        }, "Check the folder path with list_directory; parent folders are created automatically.");
      },
    }),

    edit_file: tool({
      description:
        "Replace one exact, unique text fragment in a local file. Read the file first. If the fragment is missing or appears more than once, the edit is rejected.",
      inputSchema: zodSchema(
        z.object({
          path: z.string().describe("Workspace-relative file path."),
          old_text: z.string().describe("Exact text to replace."),
          new_text: z.string().describe("Replacement text."),
        }),
      ),
      execute: async ({ path, old_text, new_text }) => {
        const denied = await checkPolicy("edit_file", path);
        if (denied) return denied;
        return attemptText(async () => {
          const text = await readLocalText(cwd, path);
          const first = text.indexOf(old_text);
          if (first < 0) return `Edit rejected: old_text was not found in ${path}. Read the file and copy the exact text.`;
          if (text.indexOf(old_text, first + old_text.length) >= 0) {
            return `Edit rejected: old_text appears more than once in ${path}. Include more surrounding text.`;
          }
          await writeLocalFile(cwd, path, text.slice(0, first) + new_text + text.slice(first + old_text.length));
          return `Edited ${path}.`;
        }, "Read the file first; edit_file needs an exact, unique fragment.");
      },
    }),

    move_file: tool({
      description:
        "Move or rename any file or folder in the local workspace, including binary files such as EPUB, MOBI, PDF and images. Use `to` as a full new path or an existing folder to move the item inside it. This does not read or rewrite the file's contents, so binary files stay intact.",
      inputSchema: zodSchema(
        z.object({
          from: z.string().describe("Workspace-relative source path."),
          to: z.string().describe("Workspace-relative destination path or folder."),
        }),
      ),
      execute: async ({ from, to }) => {
        const denied = await checkPolicy("move_file", `${from} -> ${to}`);
        if (denied) return denied;
        return attemptText(async () => {
          const result = await moveLocalEntry(cwd, from, to);
          const shape = result.directory ? "folder" : `${result.size} bytes`;
          return `Moved ${result.from} to ${result.to} (${shape}).`;
        }, "Check both paths with list_directory; a destination that already exists is refused.");
      },
    }),

    copy_file: tool({
      description:
        "Copy any file or folder in the local workspace, including binary files such as EPUB, MOBI, PDF and images. Use `to` as a full new path or an existing folder to copy the item inside it. The file's bytes are copied as-is.",
      inputSchema: zodSchema(
        z.object({
          from: z.string().describe("Workspace-relative source path."),
          to: z.string().describe("Workspace-relative destination path or folder."),
        }),
      ),
      execute: async ({ from, to }) => {
        const denied = await checkPolicy("copy_file", `${from} -> ${to}`);
        if (denied) return denied;
        return attemptText(async () => {
          const result = await copyLocalEntry(cwd, from, to);
          const shape = result.directory ? "folder" : `${result.size} bytes`;
          return `Copied ${result.from} to ${result.to} (${shape}).`;
        }, "Check both paths with list_directory; a destination that already exists is refused.");
      },
    }),

    create_directory: tool({
      description:
        "Create an empty folder in the local workspace. Parent folders are created too. Fails if the folder already exists.",
      inputSchema: zodSchema(
        z.object({
          path: z.string().describe("Workspace-relative folder path."),
        }),
      ),
      execute: async ({ path }) => {
        const denied = await checkPolicy("create_directory", path);
        if (denied) return denied;
        return attemptText(async () => {
          await makeLocalDirectory(cwd, path);
          return `Created folder ${path}.`;
        }, "Check list_directory first: the folder may already exist.");
      },
    }),

    delete_path: tool({
      description:
        "Delete a file or folder from the local workspace. It moves to the app's trash, so the change can still be undone from the app.",
      inputSchema: zodSchema(
        z.object({
          path: z.string().describe("Workspace-relative file or folder path."),
        }),
      ),
      execute: async ({ path }) => {
        const denied = await checkPolicy("delete_path", path);
        if (denied) return denied;
        return attemptText(async () => {
          await trashLocalEntry(cwd, path);
          return `Deleted ${path} (moved to trash).`;
        }, "Check the path with list_directory before deleting.");
      },
    }),

    remember: tool({
      description:
        "Save a durable note to memory. Set important=true for long-lived core preferences or facts that should never be dropped; otherwise it goes into the recent notes. Memory is shown to you automatically in later turns.",
      inputSchema: zodSchema(
        z.object({
          text: z.string().describe("The note to remember. One short paragraph."),
          scope: z.enum(["workspace", "global"]).optional().describe("Defaults to the current workspace."),
          important: z
            .boolean()
            .optional()
            .describe("True for long-lived core preferences or facts; false or omitted for recent notes."),
        }),
      ),
      execute: async ({ text, scope, important }) =>
        attemptText(
          () =>
            appendMemory
              ? appendMemory(text, scope ?? "workspace", important ?? false)
              : appendLocalMemory(
                  cwd,
                  text,
                  kind === "personal" ? "global" : (scope ?? "workspace"),
                  important ?? false,
                ),
          "The note was not saved. Continue the task without it; memory is best-effort.",
        ),
    }),

    folio_items: tool({
      description:
        "Read or change the items of a Folio (an independent local artifact under Documents/Folios/<folio>/). Actions: list, get, create, update, remove. Read the Folio's SKILL.md first for its item fields. Updates and removals require the item's current version; on a version conflict, read the item again and retry. Never edit items.json directly.",
      inputSchema: zodSchema(
        z.object({
          folio: z.string().describe("Folio id / folder name under Documents/Folios."),
          action: z.enum(["list", "get", "create", "update", "remove"]),
          id: z.string().optional().describe("Item id for get, update and remove."),
          data: z
            .record(z.string(), z.unknown())
            .optional()
            .describe("Item fields for create, or fields to merge for update. Do not include version."),
          version: z
            .number()
            .int()
            .min(1)
            .optional()
            .describe("Current item version; required for update and remove."),
        }),
      ),
      execute: async ({ folio, action, id, data, version }) => {
        const hint = "Read Documents/Folios/<folio>/SKILL.md, then use list/get to see the current items and versions.";
        if (action === "list") {
          return attemptText(async () => {
            const items = await listFolioItems(folioCtx, folio);
            return items.length ? JSON.stringify({ items }, null, 2) : "This Folio has no items.";
          }, hint);
        }
        if (action === "get") {
          if (!id) return "Item id is required for get.";
          return attemptText(async () => {
            const item = await getFolioItem(folioCtx, folio, id);
            return item ? JSON.stringify(item, null, 2) : `Item "${id}" was not found.`;
          }, hint);
        }
        if (action === "create") {
          if (!data) return "Item data is required for create.";
          const denied = await checkPolicy("write_file", `Folios/${folio}/items.json`);
          if (denied) return denied;
          return attemptText(
            async () => JSON.stringify(await createFolioItem(folioCtx, folio, data), null, 2),
            `${hint} Check whether an item with that id already exists.`,
          );
        }
        if (action === "update") {
          if (!id || !data || version === undefined) {
            return "Item id, data and version are required for update.";
          }
          const denied = await checkPolicy("write_file", `Folios/${folio}/items.json`);
          if (denied) return denied;
          return attemptText(
            async () => JSON.stringify(
              await updateFolioItem(folioCtx, folio, id, data, version),
              null,
              2,
            ),
            `${hint} After a conflict, read the item again to get its new version before retrying.`,
          );
        }
        if (action === "remove") {
          if (!id || version === undefined) return "Item id and version are required for remove.";
          const denied = await checkPolicy("write_file", `Folios/${folio}/items.json`);
          if (denied) return denied;
          return attemptText(
            async () => {
              await removeFolioItem(folioCtx, folio, id, version);
              return `Removed item "${id}" from Folio "${folio}".`;
            },
            hint,
          );
        }
        return "Unknown Folio action.";
      },
    }),

    folio_scaffold: tool({
      description:
        "Create a new Folio from the built-in starter scaffold (folio.json, items.json, preview page, SKILL.md). Choose a short path-safe id and a display name, then customize the generated preview/ files and items.",
      inputSchema: zodSchema(
        z.object({
          folio: z.string().describe("Short path-safe Folio id, e.g. yunnan-guide."),
          name: z.string().describe("Display name for the Folio."),
        }),
      ),
      execute: async ({ folio, name }) => {
        const denied = await checkPolicy("write_file", `Folios/${folio}/`);
        if (denied) return denied;
        return attemptText(
          async () => {
            const manifest = await installStarterFolio(folioCtx, folio, name);
            return `Created Folio "${manifest.name}" at Folios/${manifest.id}/. Read Folios/${manifest.id}/SKILL.md, then customize preview/ and items to satisfy the user.`;
          },
          "Check the id; an existing Folio cannot be scaffolded again. Use list_directory to inspect Folios/.",
        );
      },
    }),

    list_directory: tool({
      description:
        "List direct children of a folder in the local workspace. Omit path for the workspace root.",
      inputSchema: zodSchema(
        z.object({
          path: z.string().optional().describe("Workspace-relative directory path."),
        }),
      ),
      execute: async ({ path }) => {
        const listing = await attemptText(async () => {
          const directory = await listLocalDirectory(cwd, path ?? "");
          if (directory.entries.length === 0) return "Empty folder.";
          return directory.entries
            .map((entry) => `${entry.kind === "directory" ? "dir " : "file"}\t${entry.name}`)
            .join("\n");
        }, "Omit path to list the workspace root and walk down from there.");
        return listing;
      },
    }),

    grep: tool({
      description:
        "Search text files in the local workspace with a JavaScript regular expression. Returns matching lines with file paths. The report says how many files were scanned and whether the result was truncated.",
      inputSchema: zodSchema(
        z.object({
          pattern: z.string().describe("JavaScript regular expression."),
          path: z.string().optional().describe("Optional folder to search under."),
          case_sensitive: z.boolean().optional().describe("Defaults to false (case-insensitive)."),
          include: z
            .string()
            .optional()
            .describe("Only search files whose path ends with this suffix, for example .md or src/."),
        }),
      ),
      execute: async ({ pattern, path, case_sensitive, include }) => {
        let regex: RegExp;
        try {
          regex = new RegExp(pattern, case_sensitive ? "" : "i");
        } catch (error) {
          return `Invalid regular expression: ${error instanceof Error ? error.message : String(error)}`;
        }
        const scanned = (await walkLocalFiles(cwd, path ?? "", { maxFiles: 2_000 })).filter(
          (file) => !include || file.path.endsWith(include),
        );
        const files = scanned;
        const results: string[] = [];
        for (const file of files) {
          if (results.length >= MAX_GREP_RESULTS) break;
          let text: string;
          try {
            text = await readSearchableText(cwd, file.path);
          } catch {
            continue;
          }
          // Iterate lines without creating a huge array from split().
          let lineStart = 0;
          let lineNumber = 1;
          while (lineStart <= text.length && results.length < MAX_GREP_RESULTS) {
            const lineEnd = text.indexOf("\n", lineStart);
            const end = lineEnd === -1 ? text.length : lineEnd;
            const line = text.slice(lineStart, end);
            if (regex.test(line)) {
              results.push(`${file.path}:${lineNumber}: ${line.slice(0, 240)}`);
            }
            if (lineEnd === -1) break;
            lineStart = end + 1;
            lineNumber += 1;
          }
        }
        const capped = results.length >= MAX_GREP_RESULTS
          ? `\n\n… stopped at ${MAX_GREP_RESULTS} matches. Narrow the pattern or the path.`
          : "";
        const source = `Scanned ${files.length} files${include ? ` ending in ${include}` : ""}.`;
        return results.length > 0
          ? `${results.join("\n")}\n\n${source}${capped}`
          : `No matches for ${pattern}. ${source}`;
      },
    }),

    web_search: tool({
      description:
        "Search the public web. Use this for current facts, references, and links. Results include titles, URLs and snippets.",
      inputSchema: zodSchema(
        z.object({
          query: z.string().describe("Search query."),
        }),
      ),
      execute: async ({ query }) =>
        attemptText(
          () => searchWebKeyless(query),
          "The search failed; try a different query or answer from what you already know.",
        ),
    }),

    fetch_url: tool({
      description:
        "Read a public web page as clean Markdown. Use after web_search when a snippet is not enough. Returns at most 20k characters.",
      inputSchema: zodSchema(
        z.object({
          url: z.string().url().describe("Public http(s) URL."),
        }),
      ),
      execute: async ({ url }) =>
        attemptText(async () => {
          if (!/^https?:\/\//i.test(url)) return "Only http(s) URLs are supported.";
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 25_000);
          try {
            const response = await fetch(`https://r.jina.ai/${url}`, {
              headers: { Accept: "text/plain" },
              signal: controller.signal,
            });
            if (!response.ok) {
              return `Could not fetch ${url} (${response.status}). The page may block readers; try web_search for a snippet instead.`;
            }
            const text = await response.text();
            if (!text.trim()) return `${url} returned no readable text. Try web_search for a snippet.`;
            return clip(text, MAX_WEB_TEXT);
          } finally {
            clearTimeout(timer);
          }
        }, "The reader service may be rate limited; wait a moment or use web_search."),
    }),
  };
  return extraTools ? { ...tools, ...extraTools } as typeof tools : tools;
}
