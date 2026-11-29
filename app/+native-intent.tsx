import { openLastImportedDocument } from "../src/storage/sweep-document-inbox";

/**
 * iOS routes documents opened from other apps through the same URL machinery as
 * deep links. Those URLs point at a file, not at a route, so they are dropped
 * here and the main app opens normally; the app delegate has already copied the
 * document into the workspace by this point.
 */
export function redirectSystemPath({
  path,
}: {
  path: string;
  initial: boolean;
}): string | null {
  if (/^(file|content|assets-library|ph):/i.test(path)) {
    void openLastImportedDocument();
    return null;
  }
  return path;
}
