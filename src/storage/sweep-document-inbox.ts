import { readAsStringAsync, readDirectoryAsync, writeAsStringAsync } from "expo-file-system/legacy";
import { showToast } from "../components/Toast";
import { t } from "../i18n";
import { appWorkspaceRoot } from "./app-paths";
import { useConnectionStore } from "../stores/connection-store";
import { useFilesStore } from "../stores/files-store";
import { documentInboxUri, importDocumentInbox, importDocumentUrl } from "./document-inbox";

let inFlight: Promise<void> | null = null;

/** Shared with the native intake, visible in the Files app for diagnosis. */
async function intakeLog(message: string): Promise<void> {
  try {
    const uri = `${appWorkspaceRoot()}/intake-log.txt`;
    const existing = await readAsStringAsync(uri).catch(() => "");
    await writeAsStringAsync(uri, `${existing}${new Date().toISOString()} [js] ${message}\n`);
  } catch {
    // Diagnostics must never break an import.
  }
}

function refreshFiles(): void {
  // Only the Local backend reads this file tree; a remote workspace would just
  // re-fetch an unrelated directory.
  if (useConnectionStore.getState().mode === "local") {
    const files = useFilesStore.getState();
    void files.refreshVisibleDirectories();
    // An open file sheet keeps its own list; this tells it to re-read.
    files.bumpRefreshSignal();
  }
}

function announce(count: number): void {
  if (count === 0) return;
  refreshFiles();
  showToast(
    count === 1 ? t("files.importedOne") : t("files.importedMany", { count }),
  );
}

/**
 * Moves documents staged by iOS into the workspace, then tells the user and
 * refreshes the file tree. Shared by app launch, foregrounding, and the
 * router's document-open hook so a document cannot be imported twice.
 */
export function sweepDocumentInbox(): Promise<void> {
  if (inFlight) return inFlight;
  inFlight = importDocumentInbox()
    .then(async (count) => {
      announce(count);
      // The native intake copies some documents straight into the workspace,
      // so refresh even when Inbox was empty.
      if (count === 0) refreshFiles();
      if (count > 0) return;
      // Files that could not be moved stay in Inbox; say so instead of looking
      // like the open did nothing.
      const pending = await readDirectoryAsync(documentInboxUri()).catch(() => [] as string[]);
      if (pending.length > 0) showToast(t("files.couldNotImport"));
    })
    .catch(() => {})
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/**
 * Handles a document URL that iOS passed to the app. Most opens arrive as a
 * copy in `Documents/Inbox`; an open-in-place URL points at the original file
 * instead, so it is copied in from there — or, when the sandbox blocks the
 * read, the native intake has already copied it by the time we look.
 */
export async function receiveDocumentUrl(url: string): Promise<void> {
  await intakeLog(`url ${url}`);
  try {
    const imported = await importDocumentUrl(url);
    if (imported > 0) {
      announce(imported);
      return;
    }
  } catch (error) {
    await intakeLog(`copy failed ${error instanceof Error ? error.message : "unknown"}`);
  }
  await sweepDocumentInbox();
}
