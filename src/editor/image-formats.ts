// File extensions the reading pane treats as pictures, and the subset the
// native image loader can decode. SVG and the desktop formats (.bmp, .ico) are
// drawn by the WebView document renderer instead.
export const IMAGE_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".avif",
  ".bmp",
  ".ico",
  ".svg",
]);

export const NATIVE_IMAGE_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".avif",
]);
