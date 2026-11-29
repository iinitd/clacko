import { tool, zodSchema } from "ai";
import { z } from "zod";
import {
  copyLocalEntry,
  isEbookPath,
  isTextPath,
  listLocalDirectory,
  readLocalText,
  moveLocalEntry,
  readSearchableText,
  walkLocalFiles,
  writeLocalFile,
} from "./files";
import { appendLocalMemory } from "./memory";

const MAX_READ_CHARS = 120_000;
const MAX_GREP_RESULTS = 80;
const MAX_WEB_TEXT = 20_000;

function clip(value: string, max = MAX_READ_CHARS): string {
  return value.length > max
    ? `${value.slice(0, max)}\n\n… truncated, ${value.length - max} more characters`
    : value;
}

async function searchWeb(query: string, apiKey: string): Promise<string> {
  const response = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      api_key: apiKey,
      query,
      max_results: 6,
      include_answer: true,
      include_raw_content: false,
    }),
  });
  if (!response.ok) {
    throw new Error(`Web search failed (${response.status}).`);
  }
  const payload = (await response.json()) as {
    answer?: string;
    results?: Array<{ title?: string; url?: string; content?: string }>;
  };
  const lines: string[] = [];
  if (payload.answer?.trim()) lines.push(`Answer: ${payload.answer.trim()}`);
  for (const [index, result] of (payload.results ?? []).entries()) {
    lines.push(
      `\n[${index + 1}] ${result.title ?? "Untitled"}\n${result.url ?? ""}\n${clip(
        result.content ?? "",
        1_500,
      )}`,
    );
  }
  return lines.length > 0 ? lines.join("\n") : "No search results.";
}

export function createLocalTools(options: {
  cwd: string;
  searchApiKey?: string;
}) {
  const { cwd, searchApiKey } = options;

  return {
    read_file: tool({
      description:
        "Read a text file or an EPUB/MOBI ebook in the local workspace. Ebooks are converted to Markdown. Paths are relative to the workspace root.",
      inputSchema: zodSchema(
        z.object({
          path: z.string().describe("Workspace-relative file path."),
        }),
      ),
      execute: async ({ path }) => {
        if (!isTextPath(path) && !isEbookPath(path)) {
          return `Not a text or ebook file: ${path}`;
        }
        const text = await readSearchableText(cwd, path);
        return `File: ${path}\n\n${clip(text)}`;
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
        await writeLocalFile(cwd, path, content);
        return `Wrote ${path} (${content.length} characters).`;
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
        const text = await readLocalText(cwd, path);
        const first = text.indexOf(old_text);
        if (first < 0) return `Edit rejected: old_text was not found in ${path}.`;
        if (text.indexOf(old_text, first + old_text.length) >= 0) {
          return `Edit rejected: old_text appears more than once in ${path}. Include more surrounding text.`;
        }
        await writeLocalFile(cwd, path, text.slice(0, first) + new_text + text.slice(first + old_text.length));
        return `Edited ${path}.`;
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
        const result = await moveLocalEntry(cwd, from, to);
        const shape = result.directory ? "folder" : `${result.size} bytes`;
        return `Moved ${result.from} to ${result.to} (${shape}).`;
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
        const result = await copyLocalEntry(cwd, from, to);
        const shape = result.directory ? "folder" : `${result.size} bytes`;
        return `Copied ${result.from} to ${result.to} (${shape}).`;
      },
    }),

    remember: tool({
      description:
        "Save a durable note to the built-in memory. Use workspace scope for facts about the current workspace, and global scope for preferences that should follow every workspace. Memory is shown to you automatically in later turns.",
      inputSchema: zodSchema(
        z.object({
          text: z.string().describe("The note to remember. One short paragraph."),
          scope: z.enum(["workspace", "global"]).optional().describe("Defaults to the current workspace."),
        }),
      ),
      execute: async ({ text, scope }) => appendLocalMemory(cwd, text, scope ?? "workspace"),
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
        const directory = await listLocalDirectory(cwd, path ?? "");
        if (directory.entries.length === 0) return "Empty folder.";
        return directory.entries
          .map((entry) => `${entry.kind === "directory" ? "dir " : "file"}\t${entry.name}`)
          .join("\n");
      },
    }),

    grep: tool({
      description:
        "Search text files in the local workspace with a JavaScript regular expression. Returns matching lines with file paths.",
      inputSchema: zodSchema(
        z.object({
          pattern: z.string().describe("JavaScript regular expression."),
          path: z.string().optional().describe("Optional folder to search under."),
        }),
      ),
      execute: async ({ pattern, path }) => {
        let regex: RegExp;
        try {
          regex = new RegExp(pattern, "i");
        } catch (error) {
          return `Invalid regular expression: ${error instanceof Error ? error.message : String(error)}`;
        }
        const files = await walkLocalFiles(cwd, path ?? "", { maxFiles: 2_000 });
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
        return results.length > 0
          ? results.join("\n")
          : `No matches for ${pattern}.`;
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
      execute: async ({ query }) => {
        if (!searchApiKey) {
          return "Web search is not configured. Add a Tavily API key in the local harness settings.";
        }
        return searchWeb(query, searchApiKey);
      },
    }),

    fetch_url: tool({
      description:
        "Read a public web page as clean Markdown. Use after web_search when a snippet is not enough. Returns at most 20k characters.",
      inputSchema: zodSchema(
        z.object({
          url: z.string().url().describe("Public http(s) URL."),
        }),
      ),
      execute: async ({ url }) => {
        if (!/^https?:\/\//i.test(url)) return "Only http(s) URLs are supported.";
        const response = await fetch(`https://r.jina.ai/${url}`, {
          headers: { Accept: "text/plain" },
        });
        if (!response.ok) return `Could not fetch ${url} (${response.status}).`;
        const text = await response.text();
        return clip(text, MAX_WEB_TEXT);
      },
    }),
  };
}
