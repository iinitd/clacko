import { requireOptionalNativeModule } from "expo-modules-core";
import { Share } from "react-native";

/**
 * Native rendering for preview exports. The module is optional so a JS bundle
 * still boots on a native client that has not been rebuilt with it yet; the
 * export entry is hidden or shows a rebuild hint in that case.
 */
interface ClackoCaptureNativeModule {
  captureLongImage?(
    html: string,
    width: number,
    bannerText: string,
    settleMs: number,
  ): Promise<LongImageResult>;
  sliceLongImage?(uri: string, maxSliceHeight: number): Promise<LongImageResult[]>;
  saveImagesToPhotoLibrary?(uris: string[]): Promise<void>;
  shareImages?(uris: string[]): Promise<void>;
}

export interface LongImageResult {
  uri: string;
  width: number;
  height: number;
}

const nativeModule = requireOptionalNativeModule<ClackoCaptureNativeModule>(
  "ClackoCapture",
);

/** The native renderer is present in this build. */
export const canExportLongImage = Boolean(nativeModule?.captureLongImage);

/** The module can cut the rendered long image into chat-friendly slices. */
export const canSliceLongImage = Boolean(nativeModule?.sliceLongImage);

/** The module owns the add-only photo-library write. */
export const canSaveLongImages = Boolean(nativeModule?.saveImagesToPhotoLibrary);

/** The module can present a multi-file share sheet. */
export const canShareLongImages = Boolean(nativeModule?.shareImages);

/** The banner text is part of the exported artifact, not a translated label. */
export const LONG_IMAGE_BANNER = "Craft with Clacko";

export async function renderLongImage(
  html: string,
  width: number,
  settleMs = 300,
): Promise<LongImageResult> {
  if (!nativeModule?.captureLongImage) {
    throw new Error("Long-image export is not available in this build.");
  }
  return nativeModule.captureLongImage(
    html,
    Math.round(width),
    LONG_IMAGE_BANNER,
    settleMs,
  );
}

export async function sliceLongImage(
  result: LongImageResult,
  maxSliceHeight = 4000,
): Promise<LongImageResult[]> {
  if (!nativeModule?.sliceLongImage) {
    throw new Error("Slicing is not available in this build.");
  }
  return nativeModule.sliceLongImage(result.uri, maxSliceHeight);
}

/** Write one or more PNGs straight into the photo library. */
export async function saveLongImages(
  results: LongImageResult[],
): Promise<void> {
  if (results.length === 0) return;
  if (!nativeModule?.saveImagesToPhotoLibrary) {
    throw new Error("Saving to Photos is not available in this build.");
  }
  await nativeModule.saveImagesToPhotoLibrary(results.map((item) => item.uri));
}

/** Hand the PNGs to the system share sheet. */
export async function shareLongImages(
  results: LongImageResult[],
): Promise<void> {
  if (results.length === 0) return;
  if (nativeModule?.shareImages) {
    await nativeModule.shareImages(results.map((item) => item.uri));
    return;
  }
  // Older/partial native builds can still share a single file through RN.
  if (results.length === 1) {
    await Share.share({ url: results[0]!.uri });
    return;
  }
  throw new Error("Sharing multiple images is not available in this build.");
}
