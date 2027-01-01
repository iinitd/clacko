import { fromByteArray, toByteArray } from "base64-js";
import type { BackendDirectory, BackendDirectoryEntry, BackendFile } from "../types";
import type { CodexTransport } from "./transport";
import { asRecord, asString, CodexRpcError } from "./wire";

const MAX_FILE_BYTES = 24 * 1024 * 1024;

function isAbsolute(path: string): boolean {
  return path.startsWith("/");
}

/** Normalize a POSIX path without allowing it to leave the workspace root. */
function normalizePath(cwd: string, path: string): { relative: string; absolute: string } {
  if (!cwd || !isAbsolute(cwd)) {
    throw new CodexRpcError("PROTOCOL_ERROR", "Codex file access requires an absolute working directory.");
  }
  const root = cwd.replace(/\/+$/, "") || "/";
  const raw = isAbsolute(path) ? path : `${root}/${path}`;
  const parts: string[] = [];
  for (const part of raw.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) {
        throw new CodexRpcError("PROTOCOL_ERROR", "Codex file paths must stay inside the working directory.");
      }
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  const absolute = `/${parts.join("/")}`;
  if (root !== "/" && absolute !== root && !absolute.startsWith(`${root}/`)) {
    throw new CodexRpcError("PROTOCOL_ERROR", "Codex file paths must stay inside the working directory.");
  }
  const relative = root === "/" ? absolute.slice(1) : absolute === root ? "" : absolute.slice(root.length + 1);
  return { relative, absolute };
}

function fileKind(filePath: string): { mime: string; kind: BackendFile["kind"] } {
  const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
  if (["png", "jpg", "jpeg", "gif", "webp", "bmp", "heic"].includes(ext)) {
    return { mime: ext === "jpg" ? "image/jpeg" : `image/${ext}`, kind: "image" };
  }
  if (ext === "svg") return { mime: "image/svg+xml", kind: "image" };
  if (ext === "md" || ext === "markdown") return { mime: "text/markdown", kind: "text" };
  if (ext === "json") return { mime: "application/json", kind: "text" };
  if (ext === "html" || ext === "htm") return { mime: "text/html", kind: "text" };
  if (ext === "css") return { mime: "text/css", kind: "text" };
  if (["ts", "tsx", "js", "jsx", "xml", "yml", "yaml", "toml", "sh", "py", "go", "rs", "java", "c", "h", "cpp", "txt"].includes(ext)) {
    return { mime: "text/plain", kind: "text" };
  }
  if (["pdf"].includes(ext)) return { mime: "application/pdf", kind: "binary" };
  return { mime: "application/octet-stream", kind: "binary" };
}

export class CodexFiles {
  constructor(private readonly transport: CodexTransport) {}

  async listDirectory(cwd: string, path: string): Promise<BackendDirectory> {
    const target = normalizePath(cwd, path);
    const response = asRecord(await this.transport.request("fs/readDirectory", { path: target.absolute }));
    const rows = Array.isArray(response.entries) ? response.entries.map(asRecord) : [];
    const entries: BackendDirectoryEntry[] = [];
    for (const row of rows) {
      const name = asString(row.fileName);
      if (!name) continue;
      const kind = row.isDirectory === true ? "directory" : "file";
      const childPath = target.relative ? `${target.relative}/${name}` : name;
      entries.push({ name, path: childPath, kind, size: 0 });
    }
    return { path: target.relative, entries };
  }

  async readFile(cwd: string, path: string): Promise<BackendFile> {
    const target = normalizePath(cwd, path);
    if (!target.relative) {
      throw new CodexRpcError("PROTOCOL_ERROR", "Codex file reads require a file path.");
    }
    const [response, metadata] = await Promise.all([
      this.transport.request<Record<string, unknown>>("fs/readFile", { path: target.absolute }),
      this.transport.request<Record<string, unknown>>("fs/getMetadata", { path: target.absolute }).catch(() => null),
    ]);
    const data = asString(asRecord(response).dataBase64);
    if (data === undefined) {
      throw new CodexRpcError("PROTOCOL_ERROR", "Codex returned a file without contents.");
    }
    const bytes = toByteArray(data);
    if (bytes.length > MAX_FILE_BYTES) {
      throw new CodexRpcError("PROTOCOL_ERROR", "Codex file exceeds the 24 MiB preview limit.");
    }
    const info = asRecord(metadata);
    const modifiedMs = typeof info.modifiedAtMs === "number" && info.modifiedAtMs > 0 ? info.modifiedAtMs : undefined;
    const { mime, kind } = fileKind(target.relative);
    return {
      bytes,
      mime,
      size: typeof info.sizeBytes === "number" && info.sizeBytes > 0 ? info.sizeBytes : bytes.length,
      path: target.relative,
      kind,
      modifiedAt: new Date(modifiedMs ?? Date.now()).toISOString(),
    };
  }

  async writeTextFile(cwd: string, path: string, text: string): Promise<void> {
    await this.writeBytes(cwd, path, new TextEncoder().encode(text));
  }

  async writeBinaryFile(cwd: string, path: string, bytes: Uint8Array): Promise<void> {
    await this.writeBytes(cwd, path, new Uint8Array(bytes));
  }

  private async writeBytes(cwd: string, path: string, bytes: Uint8Array): Promise<void> {
    const target = normalizePath(cwd, path);
    if (!target.relative) {
      throw new CodexRpcError("PROTOCOL_ERROR", "Codex file writes require a file path.");
    }
    await this.transport.request("fs/writeFile", {
      path: target.absolute,
      dataBase64: fromByteArray(bytes),
    });
  }

  async createDirectory(cwd: string, path: string): Promise<void> {
    const target = normalizePath(cwd, path);
    if (!target.relative) {
      throw new CodexRpcError("PROTOCOL_ERROR", "Codex folder creation requires a folder name.");
    }
    await this.transport.request("fs/createDirectory", {
      path: target.absolute,
      recursive: true,
    });
  }
}
