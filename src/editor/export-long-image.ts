import { requireOptionalNativeModule } from "expo-modules-core";
import { Share } from "react-native";

/**
 * Turns the document's rendered HTML into one long PNG on the native side.
 *
 * The module is optional so a JS bundle still boots on a native client that
 * has not been rebuilt with it yet; the export entry is hidden in that case.
 */
interface ClackoCaptureNativeModule {
  captureLongImage?(
    html: string,
    width: number,
    bannerText: string,
    settleMs: number,
  ): Promise<LongImageResult>;
  saveToPhotoLibrary?(uri: string): Promise<void>;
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

/** The same module also owns the add-only photo-library write. */
export const canSaveLongImageToPhotos = Boolean(nativeModule?.saveToPhotoLibrary);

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

/** Hand the PNG to the system share sheet so the reader can save or send it. */
export async function shareLongImage(result: LongImageResult): Promise<void> {
  await Share.share({ url: result.uri });
}

/** Write the PNG straight into the photo library (add-only permission). */
export async function saveLongImageToPhotos(
  result: LongImageResult,
): Promise<void> {
  if (!nativeModule?.saveToPhotoLibrary) {
    throw new Error("Saving to Photos is not available in this build.");
  }
  await nativeModule.saveToPhotoLibrary(result.uri);
}
