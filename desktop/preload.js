"use strict";

const { contextBridge, ipcRenderer } = require("electron");

const paths = ipcRenderer.sendSync("clacko:paths");

// The renderer is the same web bundle the browser gets, so everything the desktop
// adds has to look like a browser API. `src/platform/desktop-file-system.ts`
// consumes this bridge as the `expo-file-system` replacement.
contextBridge.exposeInMainWorld("clacko", {
  version: paths.version,
  paths: {
    container: paths.container,
    workspace: paths.documentDirectory,
    cache: paths.cacheDirectory,
    data: paths.dataDirectory,
  },
  fs: {
    documentDirectory: paths.documentDirectory,
    cacheDirectory: paths.cacheDirectory,
    call: (request) => ipcRenderer.invoke("clacko:fs", request),
    pickFile: (options) => ipcRenderer.invoke("clacko:pick-file", options ?? {}),
    pickFolder: () => ipcRenderer.invoke("clacko:pick-folder"),
    save: (options) => ipcRenderer.invoke("clacko:save", options),
    share: (uri) => ipcRenderer.invoke("clacko:share", uri),
    reveal: (uri) => ipcRenderer.invoke("clacko:reveal", uri),
  },
  onMenu: (callback) => {
    const listener = (_event, action) => callback(action);
    ipcRenderer.on("clacko:menu", listener);
    return () => ipcRenderer.removeListener("clacko:menu", listener);
  },
  onWorkspace: (callback) => {
    const listener = (_event, workspace) => callback(workspace);
    ipcRenderer.on("clacko:workspace", listener);
    return () => ipcRenderer.removeListener("clacko:workspace", listener);
  },
});
