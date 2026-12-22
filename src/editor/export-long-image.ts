import {
  EncodingType,
  cacheDirectory,
  deleteAsync,
  makeDirectoryAsync,
  writeAsStringAsync,
} from "expo-file-system/legacy";
import { BANNER, withBannerFooter } from "./export-banner";
import {
  buildCardHtml,
  type ExportBorderStyle,
  type ExportCardStyle,
} from "./export-card";
import {
  canRender,
  canRenderFiles,
  renderFile,
  renderHtml,
  type RenderedImage,
} from "./export-render";
import { flattenRanges, type SliceRange } from "./export-slices";

export type { ExportBorderStyle, ExportCardStyle };
export type LongImageResult = RenderedImage;

/** The sheet saves finished images; rendering is image work either way. */
export { saveImages as saveLongImages } from "./export-render";

export const canExportLongImage = canRender;
export const canSplitImages = canRenderFiles;

/**
 * 414 × 553.33 points at 3x is exactly 1242 × 1660. The card is a little wider
 * than a phone page, so a phone-width document prints at 1:1 and the text keeps
 * its own size instead of being shrunk to fit.
 */
export const SPLIT_CARD_STYLE: ExportCardStyle = {
  width: 414,
  height: 1660 / 3,
  scale: 3,
  background: "#FFFFFF",
  // The frame sits close to the edge and the text starts soon after it, so the
  // card spends its area on the document rather than on trim.
  contentInset: 12,
  // Breathing room above and below the slice: a cut edge should not sit on the
  // card's edge, or code reads as if it were trimmed by the frame.
  contentInsetY: 20,
  radius: 0,
  // `contain` prints every normal slice at the same scale, because a slice no
  // taller than the window is only limited by width. The exceptions are single
  // blocks that cannot be cut: those shrink instead of being clipped.
  contentFit: "contain",
  borders: [],
  banner: { enabled: BANNER.enabled, height: BANNER.height },
};

/** The single long image: the document already ends with the banner footer. */
export const LONG_IMAGE_STYLE = {
  scale: 3,
} as const;

/**
 * How a card's content window maps to document size. `planSlices` uses it to
 * decide how much text one card can hold at full size.
 */
export function cardContentBox(style: ExportCardStyle): {
  width: number;
  height: number;
} {
  return {
    width: style.width - style.contentInset * 2,
    height:
      style.height -
      (style.contentInsetY ?? style.contentInset) * 2 -
      (style.banner.enabled ? style.banner.height : 0),
  };
}

/**
 * Styles that apply to the export only. The code block's frame is dropped so a
 * block that spans cards reads as continuous text instead of a box cut in half;
 * only colour and radius change, so the layout stays identical to the one the
 * page was measured in.
 */
const EXPORT_STYLES =
  `<style data-clacko-export="1">` +
  `.clacko-copy-button{display:none!important}` +
  `pre{background:transparent!important;border-color:transparent!important;` +
  `border-radius:0!important;box-shadow:none!important}` +
  `</style>`;

function withExportStyles(html: string): string {
  return /<\/body>/i.test(html)
    ? html.replace(/<\/body>/i, `${EXPORT_STYLES}</body>`)
    : `${html}${EXPORT_STYLES}`;
}

export async function renderLongImage(
  html: string,
  width: number,
  settleMs = 300,
  style: { scale: number } = LONG_IMAGE_STYLE,
): Promise<LongImageResult> {
  // The banner is a footer in the document itself, so the renderer prints one
  // page and never learns the export is branded.
  const document = withExportStyles(await withBannerFooter(html));
  const [image] = await renderHtml(
    document,
    width,
    [],
    style.scale,
    settleMs,
    await workDirectory(),
  );
  if (!image) throw new Error("The document could not be printed.");
  return image;
}

/**
 * One print per slice for the content, then one print per card for the frame.
 * Both are plain HTML: the crop is the slice rect, the card is CSS.
 */
export async function renderSplitImages(
  html: string,
  width: number,
  ranges: SliceRange[],
  settleMs = 300,
  style: ExportCardStyle = SPLIT_CARD_STYLE,
): Promise<LongImageResult[]> {
  const directory = await workDirectory();
  const slices = await renderHtml(
    withExportStyles(html),
    width,
    flattenRanges(ranges),
    style.scale,
    settleMs,
    directory,
  );
  if (__DEV__) {
    const box = cardContentBox(style);
    console.log(
      "[export] slices",
      JSON.stringify({
        width,
        box,
        heights: ranges.map((range) => Math.round(range.end - range.start)),
        images: slices.map((slice) => `${slice.width}x${slice.height}`),
      }),
    );
  }
  return composeCards(slices, style, settleMs, directory);
}

async function composeCards(
  slices: LongImageResult[],
  style: ExportCardStyle,
  settleMs: number,
  directory: string,
): Promise<LongImageResult[]> {
  const cards: LongImageResult[] = [];
  for (const slice of slices) {
    const page = await buildCardHtml(style, slice.uri.split("/").pop() ?? "");
    const file = `${directory}card-${cards.length}.html`;
    await writeAsStringAsync(file, page, { encoding: EncodingType.UTF8 });
    const [card] = await renderFile(
      file,
      style.width,
      [0, style.height],
      style.scale,
      // A card page is CSS plus one local image; only the document needs the
      // caller's longer settle for script-driven previews.
      Math.min(settleMs, 200),
      directory,
    );
    if (card) cards.push(card);
    await deleteAsync(file, { idempotent: true });
  }
  if (cards.length !== slices.length) {
    throw new Error("A card could not be printed.");
  }
  return cards;
}

/** A scratch folder per export: slice PNGs and card pages live side by side. */
async function workDirectory(): Promise<string> {
  if (!cacheDirectory) {
    throw new Error("No cache directory is available for the export.");
  }
  const directory = `${cacheDirectory}clacko-export-${Date.now()}/`;
  await makeDirectoryAsync(directory, { intermediates: true });
  return directory;
}
