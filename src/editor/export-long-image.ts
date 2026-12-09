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
    settleMs: number,
    styleJson: string,
  ): Promise<LongImageResult>;
  captureSplitImages?(
    html: string,
    width: number,
    settleMs: number,
    ranges: number[],
    styleJson: string,
  ): Promise<LongImageResult[]>;
  saveImagesToPhotoLibrary?(uris: string[]): Promise<void>;
  shareImages?(uris: string[]): Promise<void>;
}

export interface LongImageResult {
  uri: string;
  width: number;
  height: number;
}

/** One border, drawn at `inset` from the card edges. */
export interface ExportBorderStyle {
  /** Top/left/right inset in points. */
  inset: number;
  /** Bottom inset in points; defaults to the content area's bottom. */
  bottomInset?: number;
  color: string;
  width: number;
  radius?: number;
  /** Dash lengths in points, e.g. [4, 4]. */
  dash?: number[];
}

export interface ExportBannerStyle {
  enabled?: boolean;
  text: string;
  height: number;
  background: string;
  color: string;
  fontSize: number;
  fontWeight?: "regular" | "medium" | "semibold" | "bold";
  align?: "left" | "center" | "right";
  paddingHorizontal?: number;
  letterSpacing?: number;
}

/** A split card: fixed output size, one content window, N borders, banner. */
export interface ExportCardStyle {
  width: number;
  height: number;
  scale: number;
  background: string;
  contentInset: number;
  radius?: number;
  contentFit?: "contain" | "cover" | "width" | "height";
  borders: ExportBorderStyle[];
  banner: ExportBannerStyle;
}

/** The single long image: full-width content plus the same banner treatment. */
export interface ExportLongStyle {
  scale: number;
  background: string;
  banner: ExportBannerStyle;
}

export const DEFAULT_BANNER: ExportBannerStyle = {
  enabled: true,
  text: "Crafted with Clacko",
  // Kept low on purpose: every point of banner is a point of text the card
  // cannot show.
  height: 32,
  background: "#FFFFFF",
  color: "#17171B",
  fontSize: 10,
  fontWeight: "medium",
  align: "right",
  paddingHorizontal: 16,
  letterSpacing: 0.2,
};

/**
 * 414 × 553.33 points at 3x is exactly 1242 × 1660. The card is a little wider
 * than a phone page, so a phone-width document prints at 1:1 and the text keeps
 * its own size instead of being shrunk to fit. Presets can replace any of these
 * numbers from JS without touching the native method signature.
 */
export const SPLIT_CARD_STYLE: ExportCardStyle = {
  width: 414,
  height: 1660 / 3,
  scale: 3,
  background: "#FFFFFF",
  // The frame sits close to the edge and the text starts soon after it, so the
  // card spends its area on the document rather than on trim.
  contentInset: 12,
  radius: 0,
  contentFit: "contain",
  borders: [{ inset: 8, color: "#DBDBE0", width: 1, radius: 0 }],
  banner: DEFAULT_BANNER,
};

export const LONG_IMAGE_STYLE: ExportLongStyle = {
  scale: 3,
  background: "#FFFFFF",
  banner: DEFAULT_BANNER,
};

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

export async function renderLongImage(
  html: string,
  width: number,
  settleMs = 300,
  style: ExportLongStyle = LONG_IMAGE_STYLE,
): Promise<LongImageResult> {
  if (!nativeModule?.captureLongImage) {
    throw new Error("Long-image export is not available in this build.");
  }
  return nativeModule.captureLongImage(
    html,
    Math.round(width),
    settleMs,
    JSON.stringify(style),
  );
}

export async function renderSplitImages(
  html: string,
  width: number,
  ranges: SliceRange[],
  settleMs = 300,
  style: ExportCardStyle = SPLIT_CARD_STYLE,
): Promise<LongImageResult[]> {
  if (!nativeModule?.captureSplitImages) {
    throw new Error("Splitting is not available in this build.");
  }
  return nativeModule.captureSplitImages(
    html,
    Math.round(width),
    settleMs,
    flattenRanges(ranges),
    JSON.stringify(style),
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
