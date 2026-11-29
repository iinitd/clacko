import { showToast } from "../components/Toast";
import { t } from "../i18n";
import { useConnectionStore } from "../stores/connection-store";
import { useFilesStore } from "../stores/files-store";
import { importDocumentInbox } from "./document-inbox";

let inFlight: Promise<void> | null = null;

/**
 * Moves documents staged by iOS into the workspace, then tells the user and
 * refreshes the file tree. Shared by app launch, foregrounding, and the
 * router's document-open hook so a document cannot be imported twice.
 */
export function sweepDocumentInbox(): Promise<void> {
  if (inFlight) return inFlight;
  inFlight = importDocumentInbox()
    .then((count) => {
      if (count === 0) return;
      // Only the Local backend reads this file tree; a remote workspace would
      // just re-fetch an unrelated directory.
      if (useConnectionStore.getState().mode === "local") {
        void useFilesStore.getState().refreshVisibleDirectories();
      }
      showToast(
        count === 1
          ? t("files.importedOne")
          : t("files.importedMany", { count }),
      );
    })
    .catch(() => {})
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}
