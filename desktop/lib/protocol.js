"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");

const APP_SCHEME = "clacko";

const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".pdf": "application/pdf",
  ".epub": "application/epub+zip",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
};

function contentType(file) {
  return CONTENT_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
}

async function readIfFile(candidate) {
  try {
    const stats = await fs.stat(candidate);
    if (!stats.isFile()) return null;
    return await fs.readFile(candidate);
  } catch {
    return null;
  }
}

/**
 * Serves the exported Expo web build over `clacko://app/`.
 *
 * Requests with an extension must resolve to a real file; everything else is a
 * client-side route, so it falls back to index.html the way the dev server does.
 */
async function handleFileRequest(request, root) {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(request.url).pathname);
  } catch {
    return new Response("Bad request", { status: 400 });
  }

  const resolvedRoot = path.resolve(root);
  const candidate = path.resolve(resolvedRoot, `.${pathname}`);
  if (!candidate.startsWith(`${resolvedRoot}${path.sep}`) && candidate !== resolvedRoot) {
    return new Response("Forbidden", { status: 403 });
  }

  const hasExtension = path.extname(candidate) !== "";
  const file = await readIfFile(candidate);
  if (file) {
    return new Response(file, { status: 200, headers: { "content-type": contentType(candidate) } });
  }
  if (hasExtension) {
    return new Response("Not found", { status: 404 });
  }

  const index = await readIfFile(path.join(resolvedRoot, "index.html"));
  if (!index) return new Response("The web build is missing. Run `npm run desktop:export`.", { status: 500 });
  return new Response(index, { status: 200, headers: { "content-type": CONTENT_TYPES[".html"] } });
}

module.exports = { handleFileRequest, APP_SCHEME };
