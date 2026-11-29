import { showToast } from "../src/components/Toast";
import { receiveDocumentUrl } from "../src/storage/sweep-document-inbox";

/**
 * iOS routes documents opened from other apps through the same URL machinery as
 * deep links. Those URLs point at a file, not at a route, so they are dropped
 * here and the main app opens normally; the document itself arrives through
 * `Documents/Inbox` or as an open-in-place URL.
 */
export function redirectSystemPath({
  path,
}: {
  path: string;
  initial: boolean;
}): string | null {
  if (/^(file|content|assets-library|ph):/i.test(path)) {
    // TEMP diagnostic: proves whether the document URL reaches JS at all.
    if (__DEV__) {
      showToast(`收到文件 ${path.split("/").pop() ?? path}`);
    }
    void receiveDocumentUrl(path);
    return null;
  }
  return path;
}
