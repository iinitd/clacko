import { Asset } from "expo-asset";
import { EncodingType, readAsStringAsync } from "expo-file-system/legacy";

/**
 * The export banner, built as HTML.
 *
 * The native renderer only prints a web page; where that page ends in a name
 * strip is a JS decision. Keeping the whole banner here means changing the
 * wordmark, the wording or the type is a reload, not a new dev client.
 */
export interface BannerLook {
  enabled: boolean;
  /** Height in points; the card layout reserves this much at the bottom. */
  height: number;
  text: string;
  /** Logo height in points, the spark included. */
  logo: { enabled: boolean; height: number; gap: number };
  fontSize: number;
  fontWeight: number;
  color: string;
  background: string;
  /** Hairline that separates the strip from the content above it. */
  hairline: string;
  paddingHorizontal: number;
  letterSpacing: number;
  align: "left" | "center" | "right";
}

export const BANNER: BannerLook = {
  enabled: true,
  // Kept low on purpose: every point of banner is a point of text the card
  // cannot show.
  height: 32,
  // "Clacko" itself is the wordmark: the spark is part of the mark, not type.
  text: "Crafted with",
  logo: { enabled: true, height: 14, gap: 4 },
  fontSize: 10,
  fontWeight: 500,
  color: "#17171B",
  background: "#FFFFFF",
  hairline: "#E3E3E8",
  paddingHorizontal: 16,
  letterSpacing: 0.2,
  align: "right",
};

/** Base64 of the bundled wordmark, loaded once per app run. */
let logoDataUri: Promise<string | null> | null = null;

function loadLogoDataUri(): Promise<string | null> {
  logoDataUri ??= (async () => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const asset = Asset.fromModule(require("../../assets/clacko-wordmark.png"));
      await asset.downloadAsync();
      const uri = asset.localUri ?? asset.uri;
      if (!uri?.startsWith("file://")) return null;
      const base64 = await readAsStringAsync(uri, {
        encoding: EncodingType.Base64,
      });
      return `data:image/png;base64,${base64}`;
    } catch {
      // A missing mark costs the logo, not the export.
      return null;
    }
  })();
  return logoDataUri;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function bannerMarkup(src: string | null): string {
  const look = BANNER;
  const logo =
    look.logo.enabled && src
      ? `<img alt="" src="${src}" style="display:block;height:${look.logo.height}px;width:auto;margin-left:${look.logo.gap}px;">`
      : "";
  // The image's bottom edge is its baseline, so baseline alignment puts the
  // wordmark on the same line as the text instead of boxing them.
  return (
    `<div data-clacko-banner="1" style="display:flex;align-items:baseline;` +
    `justify-content:${look.align};box-sizing:border-box;width:100%;` +
    `height:${look.height}px;padding:0 ${look.paddingHorizontal}px;` +
    `background:${look.background};border-top:0.5px solid ${look.hairline};` +
    `flex:0 0 auto;overflow:hidden;break-inside:avoid;page-break-inside:avoid;">` +
    `<span style="font-family:-apple-system,system-ui,sans-serif;` +
    `font-size:${look.fontSize}px;font-weight:${look.fontWeight};` +
    `line-height:${look.height}px;color:${look.color};` +
    `letter-spacing:${look.letterSpacing}px;white-space:nowrap;">` +
    `${escapeHtml(look.text)}</span>${logo}</div>`
  );
}

/**
 * A whole document that prints one banner strip, used by the card renderer:
 * it snapshots this page at the card's width and lays the result at the bottom
 * of every card.
 */
export async function bannerStripDocument(): Promise<string> {
  if (!BANNER.enabled) return "";
  const logo = BANNER.logo.enabled ? await loadLogoDataUri() : null;
  const look = BANNER;
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<style>@page{margin:0}html,body{margin:0;padding:0;` +
    `background:${look.background};}` +
    `</style></head><body>${bannerMarkup(logo)}</body></html>`
  );
}

/**
 * Puts the banner at the end of the export document, so the long image is one
 * print with the strip already in it.
 */
export async function withBannerFooter(html: string): Promise<string> {
  if (!BANNER.enabled) return html;
  const logo = BANNER.logo.enabled ? await loadLogoDataUri() : null;
  const footer = bannerMarkup(logo);
  return /<\/body>/i.test(html)
    ? html.replace(/<\/body>/i, `${footer}</body>`)
    : `${html}${footer}`;
}
