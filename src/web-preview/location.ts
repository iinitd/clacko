import type { WorkspaceFiles } from "../content/workspace-files";
import { WEB_PREVIEW_DIRECTORY, WEB_PREVIEW_ENTRY } from "./types";

function safeSlug(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const slug = value.trim();
  return /^[a-z0-9][a-z0-9._-]*$/i.test(slug) ? slug : null;
}

export function joinWorkspacePath(...parts: string[]): string {
  return parts
    .filter(Boolean)
    .join("/")
    .replace(/\\/g, "/")
    .replace(/\/{2,}/g, "/")
    .replace(/^\//, "")
    .replace(/\/$/, "");
}

export function previewEntryPath(rootPath: string): string {
  return joinWorkspacePath(rootPath, WEB_PREVIEW_DIRECTORY, WEB_PREVIEW_ENTRY);
}

export async function discoverWebPreviewRoot(
  files: WorkspaceFiles,
): Promise<string | null> {
  const roots = await discoverWebPreviewRoots(files);
  return roots.length > 0 ? roots[0]! : null;
}

// Enumerate every preview root under `cwd` that resolves to a readable
// `<root>/preview/index.html`. The result preserves candidate order so the
// workspace-root preview (if any) comes before `projects/<slug>` previews,
// and previews follow the slug order yielded by the workspace entry.
//
// We also probe the top-level `projects/` directory so a workspace that
// doesn't carry a slug in its metadata still surfaces every `projects/*`
// folder with a preview inside. That makes the instance switcher list all
// previews a user might expect to see, without recursing globally.
export interface PreviewRoot {
  path: string;
  /** `<title>` of the entry html, when it has one. */
  title: string | null;
}

function entryTitle(bytes: Uint8Array): string | null {
  try {
    const html = new TextDecoder("utf-8").decode(bytes);
    const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
    const title = match?.[1]?.replace(/\s+/g, " ").trim();
    return title || null;
  } catch {
    return null;
  }
}

/**
 * The roots plus the title each page declares. The title is read while the entry
 * is already being opened for the existence check, so the instance list shows a
 * real name on its first discovery instead of falling back to the folder.
 */
export async function discoverWebPreviewRootsDetailed(
  files: WorkspaceFiles,
): Promise<PreviewRoot[]> {
  const candidates: string[] = [""];
  const seen = new Set<string>();

  try {
    const labels = await files.getWorkspaceLabels();
    const slugs = labels.map(safeSlug).filter((value): value is string => Boolean(value));
    for (const slug of slugs) candidates.push(`projects/${slug}`);
  } catch {
    // File discovery still works when display metadata is unavailable.
  }

  // Scan `projects/` once to pick up every direct subdirectory. Failures
  // (missing directory, permission errors) are swallowed because they don't
  // disqualify the other candidates.
  try {
    const listing = await files.listDirectory("projects");
    for (const entry of listing.entries) {
      if (entry.kind !== "directory") continue;
      const slug = safeSlug(entry.name);
      if (!slug) continue;
      candidates.push(`projects/${slug}`);
    }
  } catch {
    // `projects/` doesn't exist for this workspace — fine, keep the roots we had.
  }

  const uniqueCandidates = candidates.filter((rootPath) => {
    if (seen.has(rootPath)) return false;
    seen.add(rootPath);
    return true;
  });
  const results = await Promise.all(
    uniqueCandidates.map(async (rootPath) => {
      try {
        const file = await files.readFile(previewEntryPath(rootPath));
        return { path: rootPath, title: entryTitle(file.bytes) };
      } catch {
        // Candidate has no readable entry html — skip.
        return null;
      }
    }),
  );
  return results.filter((root): root is PreviewRoot => root !== null);
}

export async function discoverWebPreviewRoots(
  files: WorkspaceFiles,
): Promise<string[]> {
  return (await discoverWebPreviewRootsDetailed(files)).map((root) => root.path);
}
