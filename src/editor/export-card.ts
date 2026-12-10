import { bannerMarkup } from "./export-banner";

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

/** A split card: fixed size, one content window, N borders, a banner. */
export interface ExportCardStyle {
  width: number;
  height: number;
  scale: number;
  background: string;
  /** Left/right padding of the content window. */
  contentInset: number;
  /** Top/bottom padding of the content window; defaults to `contentInset`. */
  contentInsetY?: number;
  radius?: number;
  contentFit?: "contain" | "cover" | "width" | "height";
  borders: ExportBorderStyle[];
  banner: { enabled: boolean; height: number };
}

/** A page that shows one card, ready to be printed at card size. */
export async function buildCardHtml(
  style: ExportCardStyle,
  contentSrc: string,
): Promise<string> {
  const bannerHeight = style.banner.enabled ? style.banner.height : 0;
  const insetY = style.contentInsetY ?? style.contentInset;
  const windowWidth = style.width - style.contentInset * 2;
  const windowHeight = style.height - insetY * 2 - bannerHeight;
  const radius = style.radius ?? 0;

  const frames = style.borders
    .filter((border) => border.width > 0)
    .map((border) => {
      const bottom = border.bottomInset ?? insetY + bannerHeight;
      const line = border.dash?.length ? "dashed" : "solid";
      const rounded = border.radius
        ? `border-radius:${px(border.radius)};`
        : "";
      return (
        `<div style="position:absolute;box-sizing:border-box;` +
        `left:${px(border.inset)};top:${px(border.inset)};` +
        `right:${px(border.inset)};bottom:${px(bottom)};` +
        `border:${px(border.width)} ${line} ${border.color};${rounded}"></div>`
      );
    })
    .join("");

  const banner =
    bannerHeight > 0
      ? `<div style="position:absolute;left:0;right:0;bottom:0;` +
        `height:${px(bannerHeight)};">${await bannerMarkup()}</div>`
      : "";

  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<style>@page{margin:0}` +
    `html,body{margin:0;padding:0;background:#ffffff;` +
    `-webkit-print-color-adjust:exact;print-color-adjust:exact}` +
    `.clacko-card{position:relative;` +
    `width:${px(style.width)};height:${px(style.height)};` +
    `background:${style.background};overflow:hidden;` +
    `${radius ? `border-radius:${px(radius)};` : ""}}` +
    `.clacko-window{position:absolute;display:flex;` +
    `align-items:flex-start;justify-content:center;overflow:hidden;` +
    `left:${px(style.contentInset)};top:${px(insetY)};` +
    `width:${px(windowWidth)};height:${px(windowHeight)}}` +
    `.clacko-slice{display:block;${fitStyle(style.contentFit)}}` +
    `</style></head><body>` +
    `<div class="clacko-card">` +
    `<div class="clacko-window">` +
    `<img class="clacko-slice" alt="" src="${contentSrc}"></div>` +
    frames +
    banner +
    `</div></body></html>`
  );
}

function fitStyle(fit: ExportCardStyle["contentFit"]): string {
  switch (fit) {
    case "cover":
      return "width:100%;height:100%;object-fit:cover;";
    case "width":
      return "width:100%;height:auto;";
    case "height":
      return "height:100%;width:auto;";
    default:
      return "max-width:100%;max-height:100%;width:auto;height:auto;";
  }
}

function px(value: number): string {
  return `${Math.round(value * 1000) / 1000}px`;
}
