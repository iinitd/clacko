import { DynamicColorIOS, Platform, type ColorValue } from "react-native";
import {
  DARK_THEME,
  LIGHT_THEME,
  perTheme,
  type ThemeColors,
} from "./themes";

/**
 * Compatibility palette for styles that have not been converted to
 * `useTheme()` yet.
 *
 * The colours themselves live in `styles/themes.ts`; this file only turns the
 * two system appearances into DynamicColorIOS values so existing static
 * StyleSheets keep following the system appearance without being rebuilt.
 * Anything that must support a third theme should read `useTheme()` instead.
 *
 * Borders are the exception: RN stores them as a CALayer CGColor, which is a
 * snapshot of the resolved colour and does NOT follow a later appearance
 * switch. Switching dark → light would therefore leave dark hairlines until a
 * full reload. A translucent neutral has no light/dark side to resolve, and
 * reads correctly on both a white and a near-black surface.
 */
const dynamic = (light: string, dark: string): ColorValue =>
  Platform.OS === "ios" ? DynamicColorIOS({ light, dark, highContrastLight: light, highContrastDark: dark }) : light;

/** A palette pair, resolved by the system appearance on iOS. */
const pair = (key: keyof ThemeColors): ColorValue =>
  dynamic(LIGHT_THEME.palette.colors[key], DARK_THEME.palette.colors[key]);

/**
 * A mode-agnostic border. Border colours are snapshotted by RN, so this stays a
 * plain string: the light value works on both surfaces because it is a
 * translucent neutral.
 */
const rule = (key: "border" | "borderSoft" | "borderMuted"): string =>
  LIGHT_THEME.palette.colors[key];

export const THEME = {
  colors: {
    primary: pair("primary"),
    primaryLight: pair("primaryLight"),
    accent: pair("accent"),
    accentSoft: pair("accentSoft"),
    background: pair("background"),
    backgroundSecondary: pair("backgroundSecondary"),
    surface: pair("surface"),
    border: rule("border"),
    borderSoft: rule("borderSoft"),
    borderMuted: rule("borderMuted"),
    text: pair("text"),
    textSecondary: pair("textSecondary"),
    textMuted: pair("textMuted"),
    textSubtle: pair("textSubtle"),
    onPrimary: pair("onPrimary"),
    onAccent: pair("onAccent"),
    annotation: pair("annotation"),
    annotationBorder: pair("annotationBorder"),
    selectionFill: pair("selectionFill"),
    success: pair("success"),
    successSoft: pair("successSoft"),
    successBorder: pair("successBorder"),
    successText: pair("successText"),
    successControl: pair("successControl"),
    error: pair("error"),
    errorSoft: pair("errorSoft"),
    errorBorder: pair("errorBorder"),
    errorText: pair("errorText"),
    warning: pair("warning"),
    warningSoft: pair("warningSoft"),
    warningText: pair("warningText"),
    favorite: pair("favorite"),
    favoriteSoft: pair("favoriteSoft"),
    overlay: pair("overlay"),
    overlaySoft: pair("overlaySoft"),
    overlayStrong: pair("overlayStrong"),
    pressed: pair("pressed"),
    pressedStrong: pair("pressedStrong"),
    ripple: pair("ripple"),
    track: pair("track"),
    iconDisabled: pair("iconDisabled"),
    iconDisabledSoft: pair("iconDisabledSoft"),
    iconDisabledMedium: pair("iconDisabledMedium"),
    activityMuted: pair("activityMuted"),
    pinInactive: pair("pinInactive"),
    imageBackdrop: pair("imageBackdrop"),
    imageControl: pair("imageControl"),
    imageControlBorder: pair("imageControlBorder"),
    textOnImage: pair("textOnImage"),
    toolText: pair("toolText"),
    toolTextStrong: pair("toolTextStrong"),
    toolWarning: pair("toolWarning"),
    toolWarningStrong: pair("toolWarningStrong"),
    toolWarningDeep: pair("toolWarningDeep"),
    toastBackground: pair("toastBackground"),
    toastText: pair("toastText"),
    surfaceTranslucent: pair("surfaceTranslucent"),
    chatAssistantBubble: pair("chatAssistantBubble"),
    chatUserBubble: pair("chatUserBubble"),
    onPrimaryTrack: pair("onPrimaryTrack"),
    shadow: pair("shadow"),
  },
  spacing: {
    xs: 4,
    sm: 8,
    md: 12,
    lg: 16,
    xl: 24,
    xxl: 32,
  },
  radii: {
    sm: 6,
    md: 8,
    lg: 12,
    xl: 16,
    full: 9999,
  },
  fonts: {
    sans: Platform.select({ web: "Inter, system-ui, sans-serif", default: "System" }) as string,
    mono: Platform.select({ web: "JetBrains Mono, monospace", default: "Courier" }) as string,
  },
} as const;

/**
 * Values that cannot be used as a style colour (SVG stops, WebView props,
 * border-drawn rings) still come from the same palettes, keyed by theme.
 */
export const STATUS_DOT_RING = perTheme((theme) => theme.palette.statusDotRing);
export const SPINNER_COLOR = perTheme((theme) => theme.palette.spinner.primary);
export const SPINNER_MUTED = perTheme((theme) => theme.palette.spinner.muted);
export const SPINNER_TRACK = perTheme((theme) => theme.palette.spinner.track);
export const SELECTION_TINT = perTheme((theme) => theme.palette.selectionTint);
export const FAVORITE_RAMP = perTheme((theme) => theme.palette.favoriteRamp);

export { THEME_NAMES, THEMES, isThemeName } from "./themes";
export type { ThemeColors, ThemeDefinition, ThemeName, ThemePalette } from "./themes";
