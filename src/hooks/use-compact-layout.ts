import { Platform, useWindowDimensions } from "react-native";

// Below this width the writer collapses the three desktop panes (files,
// document, chat) into the two-page mobile shell.
export const COMPACT_BREAKPOINT = 576;
const PHONE_PORTRAIT_MAX_SHORT_SIDE = 700;

// A phone in portrait should keep the mobile shell even when its reported
// viewport is wider than the desktop breakpoint (foldables, desktop-site mode,
// or an embedded web view). iPadOS uses a Macintosh user agent, so tablets are
// only caught by the phone-sized short-side check.
function isPhonePortraitWeb(): boolean {
  if (Platform.OS !== "web" || typeof window === "undefined") return false;
  const portrait = window.innerHeight >= window.innerWidth;
  if (!portrait) return false;
  const userAgent = typeof navigator === "undefined" ? "" : navigator.userAgent;
  if (/iPhone|iPod/i.test(userAgent)) return true;
  if (/Android/i.test(userAgent) && /Mobile/i.test(userAgent)) return true;
  const touch = typeof navigator !== "undefined" && navigator.maxTouchPoints > 0;
  const shortSide = Math.min(window.screen?.width ?? 0, window.screen?.height ?? 0);
  return touch && shortSide > 0 && shortSide <= PHONE_PORTRAIT_MAX_SHORT_SIDE;
}

/** True when the app is showing the mobile shell rather than the desktop panes. */
export function useCompactLayout(): boolean {
  const { width } = useWindowDimensions();
  return width < COMPACT_BREAKPOINT || isPhonePortraitWeb();
}
