import { Platform, Share } from "react-native";
import { fromByteArray } from "base64-js";
import { makeDirectoryAsync, writeAsStringAsync } from "expo-file-system/legacy";
import { appCacheRoot } from "../storage/app-paths";
import { useConnectionStore } from "../stores/connection-store";
import { showToast } from "../components/Toast";
import { t } from "../i18n";

/**
 * Hands one workspace file to the system share sheet.
 *
 * A local file is shared from disk, so the recipient gets the document itself.
 * Files on another machine are read through the active connection and written
 * to a temporary copy first, because the share sheet cannot reach that machine.
 */
export async function shareWorkspaceFile(
  cwd: string | null,
  path: string,
): Promise<void> {
  if (!cwd) throw new Error("No working directory");
  // The share sheet only attaches files on iOS; Android shares text.
  if (Platform.OS !== "ios") throw new Error("File sharing is only available on iOS.");
  const state = useConnectionStore.getState();
  if (state.activeMode === "local") {
    await Share.share({ url: `${cwd.replace(/\/+$/, "")}/${path}` });
    return;
  }
  const client = state.client;
  if (!client) throw new Error("No active connection");
  const file = await client.readFile(cwd, path);
  const name = path.split("/").pop()?.replace(/[/\\:]/g, "_") || "file";
  const directory = `${appCacheRoot()}/share`;
  await makeDirectoryAsync(directory, { intermediates: true });
  const uri = `${directory}/${name}`;
  await writeAsStringAsync(uri, fromByteArray(file.bytes), { encoding: "base64" });
  await Share.share({ url: uri });
}

/** The same action with the failure toast every caller wants. */
export function shareFileWithToast(cwd: string | null, path: string): void {
  void shareWorkspaceFile(cwd, path).catch(() => showToast(t("editor.shareFailed")));
}
