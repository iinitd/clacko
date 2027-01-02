import { fromByteArray, toByteArray } from "base64-js";
import type { BackendDirectory, BackendDirectoryEntry, BackendFile } from "../types";
import type { DshTransport } from "./transport";
import { asNumber, asRecord, asString, DshRpcError } from "./wire";

const MAX_FILE_BYTES = 24 * 1024 * 1024;

function isAbsolute(path: string): boolean {
  return path.startsWith("/");
}

/** Normalize a POSIX path without allowing it to leave the workspace root. */
function normalizePath(cwd: string, path: string): { relative: string; absolute: string } {
  if (!cwd || !isAbsolute(cwd)) {
    throw new DshRpcError("PROTOCOL_ERROR", "DeepSeek Harness file access requires an absolute working directory.");
  }
  const root = cwd.replace(/\/+$/, "") || "/";
  const raw = isAbsolute(path) ? path : `${root}/${path}`;
  const parts: string[] = [];
  for (const part of raw.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) {
        throw new DshRpcError("PROTOCOL_ERROR", "DeepSeek Harness file paths must stay inside the working directory.");
      }
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  const absolute = `/${parts.join("/")}`;
  if (root !== "/" && absolute !== root && !absolute.startsWith(`${root}/`)) {
    throw new DshRpcError("PROTOCOL_ERROR", "DeepSeek Harness file paths must stay inside the working directory.");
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

export class DshFiles {
  private readonly transport: DshTransport;

  constructor(transport: DshTransport) {
    this.transport = transport;
  }

  async listDirectory(cwd: string, path: string): Promise<BackendDirectory> {
    const target = normalizePath(cwd, path);
    const response = asRecord(await this.transport.request("clacko/fs/list", {
      cwd: normalizePath(cwd, "").absolute,
      path: target.relative,
    }));
    const rows = Array.isArray(response.entries) ? response.entries.map(asRecord) : [];
    const entries: BackendDirectoryEntry[] = [];
    for (const row of rows) {
      const name = asString(row.name);
      if (!name) continue;
      const kind = asString(row.kind) === "directory" ? "directory" : "file";
      const childPath = asString(row.path) ?? (target.relative ? `${target.relative}/${name}` : name);
      entries.push({
        name,
        path: childPath,
        kind,
        size: asNumber(row.size) ?? 0,
        ...(asString(row.modifiedAt) ? { modifiedAt: asString(row.modifiedAt) } : {}),
      });
    }
    return { path: target.relative, entries };
  }

  async readFile(cwd: string, path: string): Promise<BackendFile> {
    const target = normalizePath(cwd, path);
    if (!target.relative) {
      throw new DshRpcError("PROTOCOL_ERROR", "DeepSeek Harness file reads require a file path.");
    }
    const response = asRecord(await this.transport.request("clacko/fs/read", { cwd, path: target.relative }));
    const data = asString(response.base64);
    if (data === undefined) {
      throw new DshRpcError("PROTOCOL_ERROR", "DeepSeek Harness returned a file without contents.");
    }
    const bytes = toByteArray(data);
    if (bytes.length > MAX_FILE_BYTES) {
      throw new DshRpcError("PROTOCOL_ERROR", "DeepSeek Harness file exceeds the 24 MiB preview limit.");
    }
    const { mime, kind } = fileKind(target.relative);
    return {
      bytes,
      mime,
      size: asNumber(response.size) ?? bytes.length,
      path: target.relative,
      kind,
      modifiedAt: asString(response.modifiedAt) ?? new Date().toISOString(),
    };
  }

  async writeTextFile(cwd: string, path: string, text: string): Promise<void> {
    const target = normalizePath(cwd, path);
    if (!target.relative) {
      throw new DshRpcError("PROTOCOL_ERROR", "DeepSeek Harness file writes require a file path.");
    }
    await this.transport.request("clacko/fs/write", { cwd, path: target.relative, text });
  }

  async writeBinaryFile(cwd: string, path: string, bytes: Uint8Array): Promise<void> {
    const target = normalizePath(cwd, path);
    if (!target.relative) {
      throw new DshRpcError("PROTOCOL_ERROR", "DeepSeek Harness file writes require a file path.");
    }
    // The daemon only accepts text; binary files are sent through the same
    // text channel when they are valid UTF-8.
    const text = new TextDecoder().decode(bytes);
    if (new TextEncoder().encode(text).length !== bytes.length) {
      throw new DshRpcError("PROTOCOL_ERROR", "DeepSeek Harness daemon does not support binary file writes.");
    }
    await this.writeTextFile(cwd, path, text);
  }

  async createDirectory(cwd: string, path: string): Promise<void> {
    const target = normalizePath(cwd, path);
    if (!target.relative) {
      throw new DshRpcError("PROTOCOL_ERROR", "DeepSeek Harness folder creation requires a folder name.");
    }
    await this.transport.request("clacko/fs/mkdir", { cwd, path: target.relative });
  }

  encodeBase64(bytes: Uint8Array): string {
    return fromByteArray(bytes);
  }
}
