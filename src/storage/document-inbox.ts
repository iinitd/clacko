import { File } from "expo-file-system";
import {
  getInfoAsync,
  moveAsync,
  readDirectoryAsync,
} from "expo-file-system/legacy";
import { appWorkspaceRoot } from "./app-paths";

/**
 * iOS copies a document opened from another app into the container's
 * `Documents/Inbox` directory. Because the workspace root *is* `Documents`,
 * everything dropped there has to be moved up into the workspace and the
 * staging folder hidden from the file tree.
 */
export function documentInboxUri(): string {
  return `${appWorkspaceRoot()}/Inbox`;
}

function withSuffix(name: string, index: number): string {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return `${name} ${index}`;
  return `${name.slice(0, dot)} ${index}${name.slice(dot)}`;
}

/** A name that does not collide with what is already in the workspace. */
function uniqueName(name: string, used: Set<string>): string {
  if (!used.has(name)) return name;
  let index = 2;
  let candidate = withSuffix(name, index);
  while (used.has(candidate)) {
    index += 1;
    candidate = withSuffix(name, index);
  }
  return candidate;
}

let inFlight: Promise<number> | null = null;

/**
 * Moves every file iOS staged in `Documents/Inbox` into the workspace root and
 * returns how many arrived. Moving keeps the staging folder empty, so a sweep
 * running twice never imports the same document twice.
 *
 * Called at launch and whenever the app becomes active: opening a document from
 * another app always brings Clacko to the foreground first.
 */
export function importDocumentInbox(): Promise<number> {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    try {
      const root = appWorkspaceRoot();
      const inbox = documentInboxUri();
      const inboxInfo = await getInfoAsync(inbox).catch(() => ({ exists: false } as const));
      if (!inboxInfo.exists) return 0;

      const names = await readDirectoryAsync(inbox).catch(() => [] as string[]);
      if (names.length === 0) return 0;

      const used = new Set(await readDirectoryAsync(root).catch(() => [] as string[]));
      let imported = 0;
      for (const name of names) {
        if (!name) continue;
        const target = uniqueName(name, used);
        try {
          await moveAsync({ from: `${inbox}/${name}`, to: `${root}/${target}` });
          used.add(target);
          imported += 1;
        } catch {
          // The sender may still be writing the file. Leave it in Inbox so the
          // next sweep picks it up instead of dropping the document.
        }
      }
      return imported;
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

/**
 * iOS can hand over an open-in-place document as a `file://` URL outside the
 * app container instead of copying it into Inbox. Copy that file in directly;
 * when the URL already points inside the workspace there is nothing to do,
 * because the Inbox sweep covers it.
 */
/**
 * iOS reports the container as `/private/var/...` while expo-file-system calls
 * it `/var/...`. Both point at the same file; comparing the raw strings would
 * treat a document that already lives in the workspace as external.
 */
function canonicalPath(path: string): string {
  return path.replace(/^\/private(?=\/var\/)/, "").replace(/\/+$/, "");
}

export async function importDocumentUrl(url: string): Promise<number> {
  if (!/^file:/i.test(url)) return 0;
  const root = appWorkspaceRoot();
  const workspace = canonicalPath(root);
  const path = canonicalPath(decodeURIComponent(url.replace(/^file:\/\//i, "")));
  if (!path || path === workspace || path.startsWith(`${workspace}/`)) return 0;

  const name = path.split("/").pop() || "document";
  const used = new Set(await readDirectoryAsync(root).catch(() => [] as string[]));
  const target = uniqueName(name, used);
  // The legacy copy API refuses any path outside its sandbox by prefix, which
  // is exactly what a document handed over by another app looks like. The File
  // API asks the system instead and starts the security scope for us.
  await new File(url).copy(new File(`${root}/${target}`));
  return 1;
}
