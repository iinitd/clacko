import { readDirectoryAsync } from "expo-file-system/legacy";
import { listLocalDirectory } from "../backend/local/files";
import { showToast } from "../components/Toast";
import { openWorkspaceDocument } from "../editor/open-document";
import { t } from "../i18n";
import { useConnectionStore } from "../stores/connection-store";
import { useEditorStore } from "../stores/editor-store";
import { useFilesStore } from "../stores/files-store";
import { appWorkspaceRoot } from "./app-paths";
import { documentInboxUri, importDocumentInbox } from "./document-inbox";

let inFlight: Promise<void> | null = null;

// TEMP: narrow down where the open stops; remove once it works.
function intakeDebug(message: string): void {
  console.log(`[intake] ${message}`);
  showToast(`[intake] ${message}`);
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
 * A document opened from another app is already in the workspace by the time
 * this runs: the app delegate copies it while the security-scoped grant is still
 * valid, because that grant cannot survive the trip through JS. Refresh the
 * tree, then open the copy the user just asked for.
 */
export async function handleOpenedDocument(url?: string): Promise<void> {
  intakeDebug(`opened ${url ?? "(no url)"}`);
  refreshFiles();
  await sweepDocumentInbox();
  if (!url) return;
  const name = documentName(url);
  if (!name) return;
  const path = await resolveImportedPath(name);
  if (!path) {
    intakeDebug(`missing ${name}`);
    return;
  }
  intakeDebug(`resolved ${path}`);
  await openWhenReady(path);
}

function documentName(url: string): string {
  const last = url.split("/").filter(Boolean).pop() ?? "";
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

/**
 * The intake appends " 2", " 3"… when a name is taken, so match the name it
 * would have produced and take the most recent one.
 */
async function resolveImportedPath(name: string): Promise<string | null> {
  const directory = await listLocalDirectory(appWorkspaceRoot(), "").catch(() => null);
  if (!directory) return null;
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const suffix = dot > 0 ? name.slice(dot) : "";
  const matches = directory.entries.filter((entry) => {
    if (entry.kind !== "file") return false;
    if (entry.name === name) return true;
    return Boolean(suffix) && entry.name.startsWith(`${stem} `) && entry.name.endsWith(suffix);
  });
  if (matches.length === 0) return null;
  matches.sort((left, right) => (right.modifiedAt ?? "").localeCompare(left.modifiedAt ?? ""));
  return matches[0].path;
}

/**
 * The app was launched by the document, so the workspace is still restoring when
 * this runs. Wait for the local session, then open the file once.
 */
async function openWhenReady(path: string): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const connection = useConnectionStore.getState();
    const files = useFilesStore.getState();
    if (connection.mode === "local" && connection.client && files.cwd) {
      try {
        const opened = await openWorkspaceDocument(files.cwd, path);
        intakeDebug(opened ? `opened ${path}` : `not current ${path}`);
        if (opened) useEditorStore.getState().showDocumentView();
      } catch (error) {
        intakeDebug(`error ${error instanceof Error ? error.message : "unknown"}`);
      }
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  intakeDebug(`timeout mode=${useConnectionStore.getState().mode} cwd=${useFilesStore.getState().cwd ?? "none"}`);
}
