import { requireOptionalNativeModule } from "expo-modules-core";
import { Share } from "react-native";

/**
 * The renderer's whole surface: print HTML, measure HTML, print a local file.
 *
 * It knows nothing about cards, crops or banners — those are decided in JS and
 * arrive as markup. The module is optional so a JS bundle still boots on a
 * native client that has not been rebuilt with it yet.
 */
interface ClackoCaptureNativeModule {
  measureHtml?(
    html: string,
    width: number,
    settleMs: number,
  ): Promise<number>;
  renderHtml?(
    html: string,
    width: number,
    rects: number[],
    scale: number,
    settleMs: number,
    outputDir: string,
  ): Promise<RenderedImage[]>;
  renderFile?(
    fileUri: string,
    width: number,
    rects: number[],
    scale: number,
    settleMs: number,
    outputDir: string,
  ): Promise<RenderedImage[]>;
  saveImagesToPhotoLibrary?(uris: string[]): Promise<void>;
  shareImages?(uris: string[]): Promise<void>;
}

export interface RenderedImage {
  uri: string;
  width: number;
  height: number;
}

const nativeModule = requireOptionalNativeModule<ClackoCaptureNativeModule>(
  "ClackoCapture",
);

if (__DEV__) {
  // The sheet reports a bare "could not render" when the bridge refuses a
  // call, so dump what the module actually exposes once per run.
  try {
    const keys = Object.keys(nativeModule ?? {});
    console.log(
      "[export] module keys:",
      keys.join(",") || "(none)",
      "| renderHtml:",
      typeof nativeModule?.renderHtml,
      "| renderFile:",
      typeof nativeModule?.renderFile,
    );
  } catch (error) {
    console.warn("[export] module probe failed", String(error));
  }

  // A call with plain scalars tells us whether a refused call is about the
  // argument list (rects is the only array we pass) or about the module.
  void nativeModule
    ?.measureHtml?.("<html><body>probe</body></html>", 100, 100)
    .then((height) => console.log("[export] measure probe:", height))
    .catch((error: unknown) =>
      console.warn("[export] measure probe failed", String(error)),
    );
}

/** The native renderer is present in this build. */
export const canRender = Boolean(nativeModule?.renderHtml);

/** Local files can be printed, which is what card composition needs. */
export const canRenderFiles = Boolean(nativeModule?.renderFile);

/** The module owns the add-only photo-library write. */
export const canSaveImages = Boolean(nativeModule?.saveImagesToPhotoLibrary);

/** The module can present a multi-file share sheet. */
export const canShareImages = Boolean(nativeModule?.shareImages);

/** Natural height of a page at `width`, as the renderer measures it. */
export async function measureHtml(
  html: string,
  width: number,
  settleMs = 300,
): Promise<number> {
  if (!nativeModule?.measureHtml) {
    throw new Error("Measuring is not available in this build.");
  }
  return nativeModule.measureHtml(html, Math.round(width), settleMs);
}

/**
 * Prints `html` into PNGs. `rects` is a flat `y, height` list; an empty list
 * prints the whole page as one image.
 */
export async function renderHtml(
  html: string,
  width: number,
  rects: number[],
  scale: number,
  settleMs: number,
  outputDir: string,
): Promise<RenderedImage[]> {
  if (!nativeModule?.renderHtml) {
    throw new Error("Rendering is not available in this build.");
  }
  return nativeModule.renderHtml(
    html,
    Math.round(width),
    rects,
    scale,
    settleMs,
    outputDir,
  );
}

/** Prints a local HTML file, resolving its images from the same folder. */
export async function renderFile(
  fileUri: string,
  width: number,
  rects: number[],
  scale: number,
  settleMs: number,
  outputDir: string,
): Promise<RenderedImage[]> {
  if (!nativeModule?.renderFile) {
    throw new Error("File rendering is not available in this build.");
  }
  return nativeModule.renderFile(
    fileUri,
    Math.round(width),
    rects,
    scale,
    settleMs,
    outputDir,
  );
}

/** Write one or more PNGs straight into the photo library. */
export async function saveImages(images: RenderedImage[]): Promise<void> {
  if (images.length === 0) return;
  if (!nativeModule?.saveImagesToPhotoLibrary) {
    throw new Error("Saving to Photos is not available in this build.");
  }
  await nativeModule.saveImagesToPhotoLibrary(images.map((item) => item.uri));
}

/** Hand the PNGs to the system share sheet. */
export async function shareImages(images: RenderedImage[]): Promise<void> {
  if (images.length === 0) return;
  if (nativeModule?.shareImages) {
    await nativeModule.shareImages(images.map((item) => item.uri));
    return;
  }
  // Older/partial native builds can still share a single file through RN.
  if (images.length === 1) {
    await Share.share({ url: images[0]!.uri });
    return;
  }
  throw new Error("Sharing multiple images is not available in this build.");
}
