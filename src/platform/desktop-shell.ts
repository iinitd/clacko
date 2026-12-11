import { router } from "expo-router";
import { useConnectionStore } from "../stores/connection-store";
import { useWriterOpeningStore } from "../stores/writer-opening-store";
import { showToast } from "../components/Toast";
import { t } from "../i18n";

/**
 * Menu-bar integration for the desktop shell.
 *
 * The shell publishes `window.clacko` (see `desktop/preload.js`). In a browser
 * there is no bridge, so every entry point here returns without touching app
 * state; the web build keeps working exactly as before.
 */

type DesktopBridge = {
  version?: string;
  paths?: { container?: string; workspace?: string; cache?: string; data?: string };
  onMenu?: (callback: (action: string) => void) => () => void;
  onWorkspace?: (callback: (workspace: string) => void) => () => void;
};

function bridge(): DesktopBridge | undefined {
  return (globalThis as { clacko?: DesktopBridge }).clacko;
}

export const isDesktopShell = Boolean(bridge());

async function openWorkspaceFolder(folder: string): Promise<void> {
  const connectionId = useConnectionStore.getState().activeConnectionId;
  if (!connectionId) {
    showToast(t("editor.desktopConnectFirst"));
    return;
  }
  const opened = await useWriterOpeningStore.getState().open({ cwd: folder, connectionId });
  if (!opened) {
    const error = useWriterOpeningStore.getState().error;
    if (error) showToast(error);
  }
}

/** Wires the native menu into the app. Safe to call more than once. */
export function installDesktopShell(): void {
  const shell = bridge();
  if (!shell) return;

  shell.onMenu?.((action) => {
    if (action === "settings") router.push("/writer/settings");
  });

  shell.onWorkspace?.((folder) => {
    void openWorkspaceFolder(folder);
  });
}
