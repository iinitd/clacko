import { requireOptionalNativeModule } from "expo-modules-core";
import { Share } from "react-native";
import { flattenRanges, type SliceRange } from "./export-slices";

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
    bannerHeight: number,
    bannerFontSize: number,
  ): Promise<LongImageResult>;
  captureSplitImages?(
    html: string,
    width: number,
    bannerText: string,
    settleMs: number,
    ranges: number[],
    frameInset: number,
    frameBackgroundColor: string,
    bannerHeight: number,
    bannerFontSize: number,
    borderColor: string,
    cardWidth: number,
    cardHeight: number,
    cardScale: number,
  ): Promise<LongImageResult[]>;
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

/** The module can print framed, block-aligned slices. */
export const canSplitImages = Boolean(nativeModule?.captureSplitImages);

/** The module owns the add-only photo-library write. */
export const canSaveLongImages = Boolean(nativeModule?.saveImagesToPhotoLibrary);

/** The module can present a multi-file share sheet. */
export const canShareLongImages = Boolean(nativeModule?.shareImages);

/** The banner text is part of the exported artifact, not a translated label. */
export const LONG_IMAGE_BANNER = "Crafted with Clacko";

export interface LongImageStyle {
  bannerHeight: number;
  bannerFontSize: number;
  frameInset: number;
  frameBackgroundColor: string;
  borderColor: string;
  /** Card size in points; split output is cardWidth × cardHeight × cardScale. */
  cardWidth: number;
  cardHeight: number;
  cardScale: number;
}

/**
 * Visual parameters live in JS: changing the banner, frame or page colour is a
 * hot reload, not a native rebuild.
 */
export const LONG_IMAGE_STYLE: LongImageStyle = {
  bannerHeight: 48,
  bannerFontSize: 13,
  frameInset: 16,
  frameBackgroundColor: "#FFFFFF",
  borderColor: "#DBDBE0",
  // 360 × 480 points at 3x is the requested 1080 × 1440 vertical card.
  cardWidth: 360,
  cardHeight: 480,
  cardScale: 3,
};

export async function renderLongImage(
  html: string,
  width: number,
  settleMs = 300,
  style: LongImageStyle = LONG_IMAGE_STYLE,
): Promise<LongImageResult> {
  if (!nativeModule?.captureLongImage) {
    throw new Error("Long-image export is not available in this build.");
  }
  return nativeModule.captureLongImage(
    html,
    Math.round(width),
    LONG_IMAGE_BANNER,
    settleMs,
    style.bannerHeight,
    style.bannerFontSize,
  );
}

export async function renderSplitImages(
  html: string,
  width: number,
  ranges: SliceRange[],
  settleMs = 300,
  style: LongImageStyle = LONG_IMAGE_STYLE,
): Promise<LongImageResult[]> {
  if (!nativeModule?.captureSplitImages) {
    throw new Error("Splitting is not available in this build.");
  }
  return nativeModule.captureSplitImages(
    html,
    Math.round(width),
    LONG_IMAGE_BANNER,
    settleMs,
    flattenRanges(ranges),
    style.frameInset,
    style.frameBackgroundColor,
    style.bannerHeight,
    style.bannerFontSize,
    style.borderColor,
    style.cardWidth,
    style.cardHeight,
    style.cardScale,
  );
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
