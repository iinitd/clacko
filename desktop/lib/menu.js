"use strict";

const { app, shell } = require("electron");
const path = require("node:path");

/**
 * The macOS menu bar.
 *
 * Every action either uses a built-in role or sends a small string to the
 * renderer, which is what keeps the menu free of app-state knowledge.
 */
function buildMenu({ send, pickFolder, documentDirectory }) {
  const openFolder = async () => {
    const picked = await pickFolder({ title: "Open a folder as the workspace" });
    if (!picked.canceled) send("clacko:workspace", picked.uri);
  };

  const template = [
    {
      label: app.name,
      submenu: [
        { role: "about" },
        { type: "separator" },
        { label: "Settings…", accelerator: "CmdOrCtrl+,", click: () => send("clacko:menu", "settings") },
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "File",
      submenu: [
        { label: "Open Folder…", accelerator: "CmdOrCtrl+O", click: openFolder },
        {
          label: "Reveal Workspace in Finder",
          click: () => {
            if (documentDirectory) shell.showItemInFolder(path.join(documentDirectory, "index.md"));
          },
        },
        { type: "separator" },
        { role: "close" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "pasteAndMatchStyle" },
        { role: "delete" },
        { role: "selectAll" },
        { type: "separator" },
        {
          label: "Speech",
          submenu: [{ role: "startSpeaking" }, { role: "stopSpeaking" }],
        },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Window",
      submenu: [{ role: "minimize" }, { role: "zoom" }, { type: "separator" }, { role: "front" }],
    },
    {
      role: "help",
      submenu: [
        { label: "Clacko Support", click: () => void shell.openExternal("https://iinitd.github.io/clacko/support.html") },
      ],
    },
  ];

  return template;
}

module.exports = { buildMenu };
