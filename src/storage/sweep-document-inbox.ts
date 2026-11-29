import {
  deleteAsync,
  readAsStringAsync,
  readDirectoryAsync,
} from "expo-file-system/legacy";
import { listLocalDirectory } from "../backend/local/files";
import { showToast } from "../components/Toast";
import { openWorkspaceDocument } from "../editor/open-document";
import { t } from "../i18n";
import { useConnectionStore } from "../stores/connection-store";
import { useEditorStore } from "../stores/editor-store";
import { useFilesStore } from "../stores/files-store";
import { useIntakeTraceStore } from "../stores/intake-trace-store";
import { appWorkspaceRoot } from "./app-paths";
import { documentInboxUri, importDocumentInbox } from "./document-inbox";

let inFlight: Promise<void> | null = null;

// TEMP: narrow down where the open stops; remove once it works.
function intakeDebug(message: string): void {
  if (!__DEV__) return;
  console.log(`[intake] ${message}`);
  useIntakeTraceStore.getState().push(message);
}

/**
 * The workspace cwd is the app's own Documents directory only for the built-in
 * Local backend. `connection.mode` cannot be used here: it is the mode currently
 * selected in the connection form, not the active connection.
 */
function localWorkspaceCwd(): string | null {
  const cwd = useFilesStore.getState().cwd;
  if (!cwd) return null;
  const root = appWorkspaceRoot().replace(/\/+$/, "");
  const normalized = cwd.replace(/\/+$/, "");
  return normalized === root || normalized.startsWith(`${root}/`) ? cwd : null;
}

function refreshFiles(): void {
  // Only the Local backend reads this file tree; a remote workspace would just
  // re-fetch an unrelated directory.
  if (!localWorkspaceCwd()) return;
  const files = useFilesStore.getState();
  void files.refreshVisibleDirectories();
  // An open file sheet keeps its own list; this tells it to re-read.
  files.bumpRefreshSignal();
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
 * The app is usually launched *by* the document, so the workspace is still
 * restoring when the open request arrives. Hold the request until the local
 * session is ready, then open it once — polling with a timeout loses the request
 * whenever restoring takes longer than the wait.
 */
let pendingPath: string | null = null;
let pendingExpiry: ReturnType<typeof setTimeout> | null = null;
let pendingUnsubscribers: Array<() => void> = [];

function workspaceReady(): boolean {
  const connection = useConnectionStore.getState();
  return Boolean(connection.client) && Boolean(localWorkspaceCwd());
}

function clearPending(): void {
  pendingPath = null;
  if (pendingExpiry) clearTimeout(pendingExpiry);
  pendingExpiry = null;
  for (const unsubscribe of pendingUnsubscribers) unsubscribe();
  pendingUnsubscribers = [];
}

function consumePendingOpen(): void {
  if (!pendingPath || !workspaceReady()) return;
  const path = pendingPath;
  const cwd = useFilesStore.getState().cwd;
  clearPending();
  if (!cwd) return;
  intakeDebug(`opening ${path} in ${cwd}`);
  void openWorkspaceDocument(cwd, path)
    .then((opened) => {
      intakeDebug(opened ? `opened ${path}` : `not current ${path}`);
      if (opened) useEditorStore.getState().showDocumentView();
    })
    .catch((error: unknown) => {
      intakeDebug(`error ${error instanceof Error ? error.message : "unknown"}`);
    });
}

function queueOpen(path: string): void {
  clearPending();
  pendingPath = path;
  consumePendingOpen();
  if (!pendingPath) return;
  pendingUnsubscribers = [
    useConnectionStore.subscribe(consumePendingOpen),
    useFilesStore.subscribe(consumePendingOpen),
  ];
  pendingExpiry = setTimeout(() => {
    if (!pendingPath) return;
    intakeDebug(`timeout cwd=${useFilesStore.getState().cwd ?? "none"}`);
    clearPending();
  }, 30_000);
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
 * The app delegate copies a document handed over by another app while the
 * security-scoped grant is still valid, and leaves its name in `.last-import`.
 * The URL itself cannot be used: it is delivered during launch, before JS is
 * running, so the open request would be lost.
 */
export async function openLastImportedDocument(): Promise<void> {
  const marker = `${appWorkspaceRoot()}/.last-import`;
  const name = await readAsStringAsync(marker).catch(() => null);
  if (!name || !name.trim()) return;
  await deleteAsync(marker, { idempotent: true }).catch(() => {});
  intakeDebug(`import ${name.trim()}`);
  refreshFiles();
  const path = await resolveImportedPath(name.trim());
  if (!path) {
    intakeDebug(`missing ${name.trim()}`);
    return;
  }
  intakeDebug(
    `resolved ${path} ready=${workspaceReady()} cwd=${useFilesStore.getState().cwd ?? "none"}`,
  );
  queueOpen(path);
}
