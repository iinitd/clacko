import type {
  BackendDirectory,
  BackendDirectoryEntry,
  BackendFile,
  BackendGitInfo,
} from "../types";
import { gitInfoCommand, parseGitInfo } from "../git-info";
import type { OpenCodeTransport } from "./transport";
import { asRecord, asString, OpenCodeRequestError } from "./wire";

const MAX_FILE_BYTES = 24 * 1024 * 1024;

function isAbsolute(path: string): boolean {
  return path.startsWith("/");
}

/** Normalize a POSIX path without allowing it to leave the workspace root. */
function normalizePath(cwd: string, path: string): { relative: string; absolute: string } {
  if (!cwd || !isAbsolute(cwd)) {
    throw new OpenCodeRequestError("PROTOCOL_ERROR", "OpenCode file access requires an absolute working directory.");
  }
  const root = cwd.replace(/\/+$/, "") || "/";
  const raw = isAbsolute(path) ? path : `${root}/${path}`;
  const parts: string[] = [];
  for (const part of raw.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) {
        throw new OpenCodeRequestError("PROTOCOL_ERROR", "OpenCode file paths must stay inside the working directory.");
      }
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  const absolute = `/${parts.join("/")}`;
  if (root !== "/" && absolute !== root && !absolute.startsWith(`${root}/`)) {
    throw new OpenCodeRequestError("PROTOCOL_ERROR", "OpenCode file paths must stay inside the working directory.");
  }
  const relative = root === "/" ? absolute.slice(1) : absolute === root ? "" : absolute.slice(root.length + 1);
  return { relative, absolute };
}

function mimeKind(mime: string, path: string): BackendFile["kind"] {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("text/") || mime === "application/json" || mime === "application/xml" ||
    mime === "application/javascript" || mime === "application/x-yaml") return "text";
  const ext = path.split(".").pop()?.toLowerCase();
  if (ext && ["md", "markdown", "txt", "ts", "tsx", "js", "jsx", "json", "css", "html", "xml", "yml", "yaml", "toml", "sh", "py", "go", "rs", "java", "c", "h", "cpp"].includes(ext)) {
    return "text";
  }
  return "binary";
}

function extractShellText(value: unknown, depth = 0): string {
  if (depth > 3 || value == null) return "";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map((item) => extractShellText(item, depth + 1)).join("");
  if (typeof value === "object") {
    const record = asRecord(value);
    for (const key of ["text", "output", "stdout", "stderr", "line", "data", "content", "result", "chunk"]) {
      if (key in record) {
        const text = extractShellText(record[key], depth + 1);
        if (text) return text;
      }
    }
  }
  return "";
}

function shellOutput(info: Record<string, unknown>): string {
  const pieces: string[] = [];
  for (const key of ["stdout", "output", "text", "result", "log", "lines", "data", "content", "stderr"] as const) {
    if (!(key in info)) continue;
    const text = extractShellText(info[key]);
    if (text) pieces.push(text);
  }
  return pieces.join("");
}

export class OpenCodeFiles {
  constructor(private readonly transport: OpenCodeTransport) {}

  private async runShell(cwd: string, command: string): Promise<{ exit: number; output: string }> {
    const location = `location[directory]=${cwd}`;
    const created = await this.transport.requestJson<Record<string, unknown>>(`/api/shell?${location}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command }),
    });
    let info = asRecord(created.data);
    const id = asString(info.id);
    if (!id) throw new OpenCodeRequestError("PROTOCOL_ERROR", "OpenCode did not start the shell command.");
    const deadline = Date.now() + 15_000;
    // Always read the shell record at least once from GET: the POST answer may
    // only carry the initial running state even for a fast command.
    for (;;) {
      if (Date.now() > deadline) {
        await this.transport
          .requestJson(`/api/shell/${encodeURIComponent(id)}?${location}`, { method: "DELETE" })
          .catch(() => {});
        throw new Error("OpenCode shell command timed out.");
      }
      const polled = await this.transport.requestJson<Record<string, unknown>>(
        `/api/shell/${encodeURIComponent(id)}?${location}`,
      );
      info = asRecord(polled.data);
      const status = asString(info.status);
      if (status && status !== "running" && status !== "pending" && status !== "queued") break;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    let output = shellOutput(info);
    try {
      const captured = await this.transport.requestJson<Record<string, unknown>>(
        `/api/shell/${encodeURIComponent(id)}/output?${location}`,
      );
      const data = asRecord(captured.data);
      const text = asString(data.output);
      if (text) output = text;
    } catch {
      // Fall back to inline output fields from the shell record.
    }
    return { exit: Number(info.exit ?? 1), output };
  }

  async getGitInfo(cwd: string): Promise<BackendGitInfo | null> {
    const result = await this.runShell(cwd, gitInfoCommand());
    if (!result.output.trim()) {
      throw new Error(`Git command returned no output (OpenCode shell exit ${result.exit}).`);
    }
    return parseGitInfo(result.output);
  }

  async listDirectory(cwd: string, path: string): Promise<BackendDirectory> {
    const target = normalizePath(cwd, path);
    // See locationQuery in sessions.ts: the native fetch layer encodes the URL
    // once, so path values are passed through unencoded.
    const params = [`location[directory]=${cwd}`];
    if (target.relative) params.push(`path=${target.relative}`);
    const response = await this.transport.requestJson<Record<string, unknown>>(`/api/fs/list?${params.join("&")}`);
    const rows = Array.isArray(response.data) ? response.data : [];
    const entries: BackendDirectoryEntry[] = [];
    for (const value of rows) {
      const row = asRecord(value);
      const rawPath = asString(row.path);
      const kind = asString(row.type) === "directory" ? "directory" : "file";
      if (!rawPath) continue;
      const childPath = rawPath.replace(/\/+$/, "");
      const name = childPath.split("/").filter(Boolean).pop();
      if (!name) continue;
      entries.push({ name, path: childPath, kind, size: 0 });
    }
    return { path: target.relative, entries };
  }

  async writeFile(cwd: string, path: string, text: string): Promise<void> {
    await this.writeBytes(cwd, path, new TextEncoder().encode(text));
  }

  async writeBinaryFile(cwd: string, path: string, bytes: Uint8Array): Promise<void> {
    await this.writeBytes(cwd, path, new Uint8Array(bytes));
  }

  private async writeBytes(cwd: string, path: string, bytes: Uint8Array<ArrayBuffer>): Promise<void> {
    const target = normalizePath(cwd, path);
    if (!target.relative) {
      throw new OpenCodeRequestError("PROTOCOL_ERROR", "OpenCode file writes require a file path.");
    }
    // Raw request body, per the endpoint's contract; it creates parent
    // directories and answers with the resolved absolute path.
    const params = `location[directory]=${cwd}&path=${target.relative}`;
    await this.transport.requestBytes(`/api/experimental/fs/write?${params}`, {
      method: "POST",
      // The endpoint only accepts a generic binary body; a text content type
      // is rejected with 415 before the bytes are read.
      headers: { "content-type": "application/octet-stream" },
      body: bytes,
    });
  }

  /**
   * `/api/fs` has no mkdir, so a new folder is created through the server's
   * location-scoped shell. The path is normalized inside the workspace and
   * quoted before it reaches the shell; the command is polled until it exits.
   */
  async createDirectory(cwd: string, path: string): Promise<void> {
    const target = normalizePath(cwd, path);
    if (!target.relative) {
      throw new OpenCodeRequestError("PROTOCOL_ERROR", "OpenCode folder creation requires a folder name.");
    }
    const quoted = `'${target.relative.replace(/'/g, `'\\''`)}'`;
    const location = `location[directory]=${cwd}`;
    const created = await this.transport.requestJson<Record<string, unknown>>(`/api/shell?${location}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command: `mkdir -p -- ${quoted}` }),
    });
    const shell = asRecord(created.data);
    const id = asString(shell.id);
    if (!id) {
      throw new OpenCodeRequestError("PROTOCOL_ERROR", "OpenCode did not start the folder command.");
    }
    let info = shell;
    const deadline = Date.now() + 15_000;
    while (asString(info.status) === "running") {
      if (Date.now() > deadline) {
        await this.transport
          .requestJson(`/api/shell/${encodeURIComponent(id)}?${location}`, { method: "DELETE" })
          .catch(() => {});
        throw new Error("OpenCode did not finish creating the folder in time.");
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
      const polled = await this.transport.requestJson<Record<string, unknown>>(
        `/api/shell/${encodeURIComponent(id)}?${location}`,
      );
      info = asRecord(polled.data);
    }
    if (asString(info.status) !== "exited" || Number(info.exit ?? 1) !== 0) {
      throw new Error("OpenCode could not create the folder.");
    }
  }

  async readFile(cwd: string, path: string): Promise<BackendFile> {
    const target = normalizePath(cwd, path);
    if (!target.relative) {
      throw new OpenCodeRequestError("PROTOCOL_ERROR", "OpenCode file reads require a file path.");
    }
    const params = `location[directory]=${cwd}`;
    const result = await this.transport.requestBytes(`/api/fs/read/${target.relative}?${params}`);
    if (result.bytes.length > MAX_FILE_BYTES) {
      throw new OpenCodeRequestError("PROTOCOL_ERROR", "OpenCode file exceeds the 24 MiB preview limit.");
    }
    return {
      bytes: result.bytes,
      mime: result.mime,
      size: result.bytes.length,
      path: target.relative,
      kind: mimeKind(result.mime, target.relative),
      modifiedAt: result.modifiedAt ?? new Date().toISOString(),
    };
  }
}
