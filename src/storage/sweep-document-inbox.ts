import { readDirectoryAsync } from "expo-file-system/legacy";
import { showToast } from "../components/Toast";
import { t } from "../i18n";
import { useConnectionStore } from "../stores/connection-store";
import { useFilesStore } from "../stores/files-store";
import { documentInboxUri, importDocumentInbox, importDocumentUrl } from "./document-inbox";

let inFlight: Promise<void> | null = null;

function announce(count: number): void {
  if (count === 0) return;
  // Only the Local backend reads this file tree; a remote workspace would just
  // re-fetch an unrelated directory.
  if (useConnectionStore.getState().mode === "local") {
    void useFilesStore.getState().refreshVisibleDirectories();
  }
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
 * read, the native intake has already staged it in Inbox by the time we look.
 */
export async function receiveDocumentUrl(url: string): Promise<void> {
  try {
    const imported = await importDocumentUrl(url);
    if (imported > 0) {
      announce(imported);
      return;
    }
  } catch {
    // Fall through to the Inbox sweep: the file may have been staged natively.
  }
  await sweepDocumentInbox();
  // The native copy runs on the same launch, so give it a moment before
  // deciding the open produced nothing.
  const pending = await readDirectoryAsync(documentInboxUri()).catch(() => [] as string[]);
  if (pending.length === 0) {
    await new Promise((resolve) => setTimeout(resolve, 700));
    await sweepDocumentInbox();
  }
}
