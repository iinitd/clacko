"use strict";

const { app, BrowserWindow, dialog, ipcMain, Menu, protocol, shell } = require("electron");
const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const { handleFileRequest, APP_SCHEME } = require("./lib/protocol");
const { runFileSystemOperation } = require("./lib/fs");
const { buildMenu } = require("./lib/menu");

const isDevelopment = Boolean(process.env.CLACKO_DEV_SERVER);

// `userData` is derived from the app name at first use; name it before asking
// for any path so config lands in Application Support/Clacko rather than under
// the npm package name.
app.setName("Clacko");

// Files the app may read and write. Documented in desktop/README.md: the
// renderer is untrusted web content, so a path outside these roots is refused
// except for folders the user picked through a native dialog.
const container = path.join(app.getPath("userData"));
const paths = {
  container,
  documentDirectory: path.join(container, "Documents"),
  cacheDirectory: path.join(container, "Library", "Caches"),
  dataDirectory: path.join(container, "app_Clacko"),
  version: app.getVersion(),
};

/** Folders the user opened through a dialog; the file system may touch these. */
const grantedRoots = new Set();

let mainWindow = null;

function appDistRoot() {
  // Packaged: electron-builder copies the exported web build into resources.
  // Development: it sits in the repository next to desktop/.
  const packaged = path.join(process.resourcesPath ?? "", "app-dist");
  if (process.env.CLACKO_APP_DIST) return process.env.CLACKO_APP_DIST;
  if (fsSync.existsSync(packaged)) return packaged;
  return path.join(__dirname, "..", "dist");
}

async function ensureDirectories() {
  for (const directory of [paths.documentDirectory, paths.cacheDirectory, paths.dataDirectory]) {
    await fs.mkdir(directory, { recursive: true });
  }
}

async function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 720,
    minHeight: 520,
    show: false,
    title: "Clacko",
    backgroundColor: "#ffffff",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });

  mainWindow.once("ready-to-show", () => mainWindow?.show());
  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  // The app opens its own windows for links; anything else belongs to the
  // system browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });

  if (process.env.CLACKO_SMOKE) attachSmokeTest(mainWindow);

  if (isDevelopment) {
    await mainWindow.loadURL(process.env.CLACKO_DEV_SERVER);
  } else {
    await mainWindow.loadURL(`${APP_SCHEME}://app/`);
  }
}

/**
 * Headless check used by `npm run desktop:smoke`: report renderer errors,
 * capture the window, then quit so the run can be scripted. Listens before the
 * load starts, otherwise `did-finish-load` has already fired.
 */
function attachSmokeTest(window) {
  window.webContents.on("console-message", (event, level, message) => {
    const text = typeof event?.message === "string" ? event.message : message;
    const severity = typeof event?.level === "string" ? event.level : level;
    if (severity === "error" || severity === "warning" || (typeof severity === "number" && severity >= 2)) {
      console.log(`[renderer:${severity}]`, text);
    }
  });
  window.webContents.on("did-fail-load", (_event, code, description, url) => {
    console.log("[smoke] did-fail-load", code, description, url);
  });
  window.webContents.once("did-finish-load", async () => {
    await new Promise((resolve) => setTimeout(resolve, Number(process.env.CLACKO_SMOKE_DELAY ?? 6000)));
    try {
      const image = await window.webContents.capturePage();
      const target = process.env.CLACKO_SMOKE_OUT ?? path.join(app.getPath("temp"), "clacko-smoke.png");
      await fs.writeFile(target, image.toPNG());
      console.log("[smoke] captured", target);
    } catch (error) {
      console.log("[smoke] capture failed", error);
    }
    app.quit();
  });
}

function sendToRenderer(channel, payload) {
  const window = mainWindow;
  if (!window || window.isDestroyed()) return;
  window.webContents.send(channel, payload);
}

async function pickFolder(options = {}) {
  const result = await dialog.showOpenDialog(mainWindow ?? undefined, {
    properties: ["openDirectory", "createDirectory"],
    title: options.title ?? "Choose a folder",
    buttonLabel: options.buttonLabel ?? "Open",
  });
  if (result.canceled || result.filePaths.length === 0) return { canceled: true };
  const folder = result.filePaths[0];
  grantedRoots.add(folder);
  return { canceled: false, uri: folder };
}

function registerIpc() {
  ipcMain.on("clacko:paths", (event) => {
    event.returnValue = paths;
  });

  ipcMain.handle("clacko:fs", async (_event, request) => {
    return runFileSystemOperation(request, { grantedRoots, container });
  });

  ipcMain.handle("clacko:pick-file", async (_event, options = {}) => {
    const filters = Array.isArray(options.filters) && options.filters.length
      ? options.filters
      : [{ name: "Documents", extensions: ["md", "markdown", "txt", "html", "pdf", "epub", "png", "jpg", "jpeg", "gif", "webp"] }];
    const result = await dialog.showOpenDialog(mainWindow ?? undefined, {
      properties: ["openFile"],
      title: options.title ?? "Open a file",
      filters,
    });
    if (result.canceled || result.filePaths.length === 0) return { canceled: true };
    return { canceled: false, uri: result.filePaths[0] };
  });

  ipcMain.handle("clacko:pick-folder", async () => pickFolder());

  ipcMain.handle("clacko:save", async (_event, options = {}) => {
    const result = await dialog.showSaveDialog(mainWindow ?? undefined, {
      title: options.title ?? "Save",
      defaultPath: options.suggestedName ?? "document.md",
    });
    if (result.canceled || !result.filePath) return { canceled: true };
    const encoding = options.encoding === "base64" ? "base64" : "utf8";
    await fs.writeFile(result.filePath, options.data ?? "", { encoding });
    return { canceled: false, uri: result.filePath };
  });

  ipcMain.handle("clacko:share", async (_event, uri) => {
    // macOS: the share sheet is reachable through the Services menu, but the
    // closest programmatic equivalent that always works is revealing the file.
    shell.showItemInFolder(uri);
  });

  ipcMain.handle("clacko:reveal", async (_event, uri) => {
    shell.showItemInFolder(uri);
  });
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
]);

app.whenReady().then(async () => {
  await ensureDirectories();
  protocol.handle(APP_SCHEME, (request) => handleFileRequest(request, appDistRoot()));
  registerIpc();
  Menu.setApplicationMenu(Menu.buildFromTemplate(buildMenu({
    send: sendToRenderer,
    pickFolder: (options) => pickFolder(options),
    documentDirectory: paths.documentDirectory,
  })));
  await createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

// The renderer never navigates away from the app scheme; a stray navigation
// would leave the window blank with no way back.
app.on("web-contents-created", (_event, contents) => {
  contents.on("will-navigate", (event, url) => {
    if (url.startsWith(`${APP_SCHEME}://`)) return;
    event.preventDefault();
    if (/^https?:/i.test(url)) void shell.openExternal(url);
  });
});

module.exports = { paths };
