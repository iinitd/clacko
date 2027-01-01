// A dependency-free Node script placed at <workspace>/Folios/.folio-cli.mjs so
// remote agents (whose shell runs on the workspace machine) get the same
// item API + version checks as the local folio_items tool, plus a scaffold
// command carrying the starter Folio skill/template. The app writes or updates
// this file over the active backend connection; no separate transfer.
import { STARTER_FOLIO_FILES } from "./folio-template";

export const FOLIO_CLI_PATH = "Folios/.folio-cli.mjs";

const STARTER_FILES_JSON = JSON.stringify(STARTER_FOLIO_FILES);

export const FOLIO_CLI_SCRIPT = `#!/usr/bin/env node
// Folio CLI — managed by Clacko; do not edit by hand.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const foliosRoot = dirname(fileURLToPath(import.meta.url));
const STARTER_FILES = ${STARTER_FILES_JSON};

function usage() {
  console.error([
    "Usage: node Folios/.folio-cli.mjs <folio> <action> [args]",
    "  scaffold '<display name>'  create a new Folio from the built-in starter",
    "  list",
    "  get <itemId>",
    "  create '<json object>'",
    "  update <itemId> <version> '<json patch>'",
    "  remove <itemId> <version>",
  ].join("\\n"));
  process.exit(2);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"]/g, function (ch) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch];
  });
}

function scaffold(folio, name) {
  const folder = join(foliosRoot, folio);
  if (existsSync(join(folder, "folio.json"))) {
    fail('Folio "' + folio + '" already exists');
  }
  const safeName = escapeHtml(name);
  const files = {
    "folio.json": JSON.stringify({ id: folio, name: name, chrome: "full" }, null, 2) + "\\n",
    "items.json": JSON.stringify({ items: [] }, null, 2) + "\\n",
  };
  for (const path of Object.keys(STARTER_FILES)) {
    files[path] = STARTER_FILES[path]
      .replaceAll("__FOLIO_ID__", folio)
      .replaceAll("__FOLIO_NAME__", safeName);
  }
  for (const relative of Object.keys(files)) {
    const target = join(folder, relative);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, files[relative]);
  }
  process.stdout.write(JSON.stringify({ id: folio, name: name, folder: "Folios/" + folio + "/" }, null, 2) + "\\n");
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function validateId(raw) {
  const id = String(raw || "").trim();
  if (!id || id === "." || id === ".." || /[\\\\/:*?"<>|\\u0000-\\u001f]/.test(id)) {
    fail("Invalid Folio id: " + String(raw));
  }
  return id;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function itemsPath(folio) {
  return join(foliosRoot, folio, "items.json");
}

function readDoc(folio) {
  const path = itemsPath(folio);
  if (!existsSync(path)) return { items: [] };
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    fail("items.json is invalid JSON: " + String(error && error.message ? error.message : error));
  }
  const list = isPlainObject(parsed) && Array.isArray(parsed.items)
    ? parsed.items
    : Array.isArray(parsed) ? parsed : null;
  if (!list) fail("items.json must contain an items array");
  const items = [];
  for (const item of list) {
    if (!isPlainObject(item)) continue;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    if (!id) continue;
    const version = typeof item.version === "number" && Number.isInteger(item.version) && item.version >= 1
      ? item.version
      : 1;
    items.push({ ...item, id, version });
  }
  return { items };
}

function writeDoc(folio, doc) {
  const path = itemsPath(folio);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ items: doc.items }, null, 2) + "\\n");
}

function parseVersion(raw) {
  const version = Number(raw);
  if (!Number.isInteger(version) || version < 1) fail("A valid item version is required");
  return version;
}

const [folioArg, action, ...args] = process.argv.slice(2);
if (!folioArg || !action || action === "help" || action === "--help") usage();
const folio = validateId(folioArg);

if (action === "scaffold" || action === "new" || action === "init") {
  if (!args[0]) usage();
  scaffold(folio, args.join(" "));
} else {
const doc = readDoc(folio);

if (action === "list") {
  process.stdout.write(JSON.stringify(doc.items, null, 2) + "\\n");
} else if (action === "get") {
  if (!args[0]) usage();
  const item = doc.items.find((entry) => entry.id === args[0]) || null;
  process.stdout.write(JSON.stringify(item, null, 2) + "\\n");
} else if (action === "create") {
  let input;
  try { input = JSON.parse(args[0] || ""); } catch { fail("create expects a JSON object"); }
  if (!isPlainObject(input)) fail("create expects a JSON object");
  const id = typeof input.id === "string" && input.id.trim()
    ? input.id.trim()
    : "item-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
  if (doc.items.some((entry) => entry.id === id)) fail('An item with id "' + id + '" already exists');
  const item = { ...input, id, version: 1 };
  doc.items.push(item);
  writeDoc(folio, doc);
  process.stdout.write(JSON.stringify(item, null, 2) + "\\n");
} else if (action === "update") {
  if (args.length < 3) usage();
  const target = args[0];
  const expected = parseVersion(args[1]);
  let patch;
  try { patch = JSON.parse(args[2]); } catch { fail("update expects a JSON patch"); }
  if (!isPlainObject(patch)) fail("update expects a JSON patch");
  const index = doc.items.findIndex((entry) => entry.id === target);
  if (index < 0) fail('Item "' + target + '" was not found');
  const current = doc.items[index];
  if (current.version !== expected) {
    fail('Conflict: item "' + target + '" is at version ' + current.version + ", not " + expected + ". Read it again and retry.");
  }
  const updated = { ...current, ...patch, id: current.id, version: current.version + 1 };
  doc.items[index] = updated;
  writeDoc(folio, doc);
  process.stdout.write(JSON.stringify(updated, null, 2) + "\\n");
} else if (action === "remove") {
  if (args.length < 2) usage();
  const target = args[0];
  const expected = parseVersion(args[1]);
  const index = doc.items.findIndex((entry) => entry.id === target);
  if (index < 0) fail('Item "' + target + '" was not found');
  const current = doc.items[index];
  if (current.version !== expected) {
    fail('Conflict: item "' + target + '" is at version ' + current.version + ", not " + expected + ". Read it again and retry.");
  }
  doc.items.splice(index, 1);
  writeDoc(folio, doc);
  process.stdout.write("true\\n");
} else {
  usage();
}
}
`;
