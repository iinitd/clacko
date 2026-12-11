"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");

/**
 * The `expo-file-system/legacy` surface, backed by Node.
 *
 * The renderer only ever passes absolute paths. Anything outside the app
 * container or a folder the user opened through a dialog is refused, so a
 * compromised renderer cannot read the rest of the disk through this bridge.
 */

function normalize(uri) {
  if (typeof uri !== "string" || uri.length === 0) throw new Error("A path is required.");
  if (uri.includes("\0")) throw new Error("Invalid path.");
  const withoutScheme = uri.startsWith("file://") ? decodeURIComponent(uri.slice("file://".length)) : uri;
  return path.resolve(withoutScheme);
}

function isInside(target, root) {
  return target === root || target.startsWith(`${root}${path.sep}`);
}

function assertAllowed(target, { grantedRoots, container }) {
  const roots = [path.resolve(container), ...[...grantedRoots].map((entry) => path.resolve(entry))];
  if (roots.some((root) => isInside(target, root))) return;
  const error = new Error(`Access to ${target} is outside the app's folders.`);
  error.code = "EACCES";
  throw error;
}

async function getInfo(target, options) {
  try {
    const stats = await fs.stat(target);
    return {
      exists: true,
      uri: target,
      isDirectory: stats.isDirectory(),
      ...(options.size ? { size: stats.size } : {}),
      modificationTime: stats.mtimeMs / 1000,
    };
  } catch {
    return { exists: false, uri: target, isDirectory: false };
  }
}

async function runFileSystemOperation(request, context) {
  const { op } = request ?? {};
  if (typeof op !== "string") throw new Error("Unknown file system operation.");

  // getInfo must answer "missing" rather than throw, because callers use it as
  // an existence check.
  if (op === "getInfo") {
    const target = normalize(request.uri);
    assertAllowed(target, context);
    return getInfo(target, { size: Boolean(request.size) });
  }

  const target = request.uri ? normalize(request.uri) : undefined;
  if (target) assertAllowed(target, context);

  switch (op) {
    case "makeDirectory":
      await fs.mkdir(target, { recursive: Boolean(request.intermediates) });
      return null;

    case "readDirectory":
      return await fs.readdir(target);

    case "readDirectoryInfo": {
      const entries = await fs.readdir(target, { withFileTypes: true });
      return entries.map((entry) => ({ name: entry.name, isDirectory: entry.isDirectory() }));
    }

    case "readAsString": {
      const encoding = request.encoding === "base64" ? "base64" : "utf8";
      if (typeof request.position === "number" || typeof request.length === "number") {
        const handle = await fs.open(target, "r");
        try {
          const length = typeof request.length === "number" ? request.length : 1024 * 1024;
          const buffer = Buffer.alloc(length);
          const { bytesRead } = await handle.read(buffer, 0, length, request.position ?? 0);
          return buffer.subarray(0, bytesRead).toString(encoding);
        } finally {
          await handle.close();
        }
      }
      return await fs.readFile(target, { encoding });
    }

    case "writeAsString":
      await fs.writeFile(target, request.contents ?? "", { encoding: request.encoding === "base64" ? "base64" : "utf8" });
      return null;

    case "delete":
      try {
        await fs.rm(target, { recursive: true, force: Boolean(request.idempotent) });
      } catch (error) {
        if (!request.idempotent) throw error;
      }
      return null;

    case "move": {
      const destination = normalize(request.to);
      assertAllowed(destination, context);
      await fs.rename(target, destination);
      return null;
    }

    case "copy": {
      const destination = normalize(request.to);
      assertAllowed(destination, context);
      await fs.cp(target, destination, { recursive: true, force: true });
      return null;
    }

    default:
      throw new Error(`Unsupported file system operation: ${op}`);
  }
}

module.exports = { runFileSystemOperation };
