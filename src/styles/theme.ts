import { DynamicColorIOS, Platform, type ColorValue } from "react-native";

/**
 * Central colour tokens. On iOS most tokens are DynamicColorIOS values, so the
 * UI follows the light/dark appearance without re-creating styles.
 *
 * Borders are the exception: RN stores them as a CALayer CGColor, which is a
 * snapshot of the resolved colour and does NOT follow a later appearance
 * switch. Switching dark → light would therefore leave dark hairlines until a
 * full reload. A translucent neutral has no light/dark side to resolve, and
 * reads correctly on both a white and a near-black surface.
 *
 * Web and Android currently use the light value of every dynamic token.
 */
const dynamic = (light: string, dark: string): ColorValue =>
  Platform.OS === "ios" ? DynamicColorIOS({ light, dark, highContrastLight: light, highContrastDark: dark }) : light;

/** Mode-agnostic border colour: light grey on white, subtle edge on dark. */
const rule = (alpha: number): string => `rgba(128,128,128,${alpha})`;

/**
 * The ring around a status dot, chosen to match the surface behind it. Border
 * colours are snapshotted by RN (see above), so this stays a plain pair and the
 * components pick one from the resolved appearance; using a DynamicColorIOS
 * token here would leave the old appearance's ring after a live switch.
 */
export const STATUS_DOT_RING = { light: "#ffffff", dark: "#17171a" } as const;

/**
 * Spinner colours as resolved pairs. The ring is drawn with border colours,
 * which React Native snapshots into a CALayer CGColor: a dynamic token would
 * keep the appearance it was created in, leaving a near-black ring on a dark
 * background.
 */
export const SPINNER_COLOR = { light: "#18181b", dark: "#f5f5f6" } as const;
export const SPINNER_MUTED = { light: "#b3b3bc", dark: "#74747d" } as const;
export const SPINNER_TRACK = {
  light: "rgba(148,163,184,0.22)",
  dark: "rgba(161,161,170,0.3)",
} as const;

/**
 * The WKWebView selection tint: text highlight, caret and drag handles.
 *
 * This travels to the native view as a prop, not as a style, and the view only
 * adopts a new value when the prop itself changes. A DynamicColorIOS token keeps
 * the same identity across an appearance switch, so the web view kept the old
 * tint and fell back to the system grey once its content reloaded. Passing the
 * literal for the resolved appearance makes the prop actually change.
 */
export const SELECTION_TINT = { light: "#EAB308", dark: "#FACC15" } as const;

// Yellow-to-brown ramp for a favourited workspace row. Kept as plain hex per
// appearance because the row paints it as a strip gradient inside a mask, not
// as a single theme colour.
export const FAVORITE_RAMP = {
  light: ["#d5a307", "#9c680e", "#5c3b0a", "#332104"],
  dark: ["#e0b114", "#ab7611", "#8a5a0e", "#6a440d"],
} as const;

export const THEME = {
  colors: {
    primary: dynamic("#18181b", "#f5f5f6"),
    primaryLight: dynamic("#3f3f46", "#d4d4d8"),
    accent: dynamic("#5b5bd6", "#818cf8"),
    accentSoft: dynamic("#eeeefe", "#1e1b4b"),
    background: dynamic("#ffffff", "#17171a"),
    backgroundSecondary: dynamic("#fafafa", "#1c1c20"),
    surface: dynamic("#f4f4f5", "#29292e"),
    border: rule(0.22),
    borderSoft: rule(0.18),
    borderMuted: rule(0.25),
    text: dynamic("#18181b", "#e4e4e7"),
    textSecondary: dynamic("#71717a", "#b0b0b8"),
    textMuted: dynamic("#a1a1aa", "#85858e"),
    textSubtle: dynamic("#b3b3bc", "#74747d"),
    onPrimary: dynamic("#ffffff", "#121214"),
    onAccent: dynamic("#ffffff", "#121214"),
    annotation: dynamic("#fef08a", "#713f12"),
    annotationBorder: dynamic("#eab308", "#facc15"),
    // The signature yellow for "this is the selection": the quoted passage
    // carried into the composer. Translucent in both appearances so it sits on
    // the surface instead of covering it: light needs enough colour to register
    // on white, dark stays dimmer so it reads as a tint rather than a block.
    // Never used for row fills — a large block of it reads as brown in dark.
    selectionFill: dynamic("rgba(250,204,21,0.18)", "rgba(250,204,21,0.10)"),
    success: dynamic("#22c55e", "#4ade80"),
    successSoft: dynamic("#ecfdf5", "#052e16"),
    successBorder: dynamic("#86efac", "#166534"),
    successText: dynamic("#065f46", "#86efac"),
    successControl: dynamic("rgba(255,255,255,0.72)", "rgba(134,239,172,0.14)"),
    error: dynamic("#ef4444", "#f87171"),
    errorSoft: dynamic("#fef2f2", "#450a0a"),
    errorBorder: dynamic("#fecaca", "#7f1d1d"),
    errorText: dynamic("#b91c1c", "#fca5a5"),
    warning: dynamic("#f59e0b", "#fbbf24"),
    warningSoft: dynamic("#fef7d6", "#3f2d05"),
    warningText: dynamic("#8a6100", "#fbbf24"),
    // Solid fallback where the mask cannot paint a ramp (web): a favourited
    // workspace's glyph and name use this yellow.
    favorite: dynamic("#d5a307", "#e0b114"),
    // The open workspace row keeps a pale wash of that yellow instead of the
    // neutral selected grey.
    favoriteSoft: dynamic("#fef9e6", "rgba(224,177,20,0.10)"),
    overlay: dynamic("rgba(15,23,42,0.32)", "rgba(0,0,0,0.55)"),
    overlaySoft: dynamic("rgba(15,23,42,0.18)", "rgba(0,0,0,0.45)"),
    overlayStrong: dynamic("rgba(15,23,42,0.82)", "rgba(0,0,0,0.86)"),
    pressed: dynamic("rgba(15,23,42,0.04)", "rgba(255,255,255,0.06)"),
    pressedStrong: dynamic("rgba(15,23,42,0.06)", "rgba(255,255,255,0.09)"),
    ripple: dynamic("rgba(24,24,27,0.06)", "rgba(255,255,255,0.1)"),
    track: dynamic("rgba(118,118,128,0.09)", "rgba(120,120,128,0.24)"),
    iconDisabled: dynamic("rgba(148,163,184,0.5)", "rgba(113,113,122,0.55)"),
    iconDisabledSoft: dynamic("rgba(148,163,184,0.2)", "rgba(113,113,122,0.28)"),
    iconDisabledMedium: dynamic("rgba(148,163,184,0.4)", "rgba(113,113,122,0.5)"),
    activityMuted: dynamic("#c6c6ce", "#52525b"),
    pinInactive: dynamic("rgba(161,161,170,0.55)", "rgba(161,161,170,0.45)"),
    imageBackdrop: dynamic("#0f172a", "#000000"),
    imageControl: dynamic("rgba(255,255,255,0.16)", "rgba(0,0,0,0.4)"),
    imageControlBorder: dynamic("rgba(255,255,255,0.6)", "rgba(255,255,255,0.5)"),
    textOnImage: dynamic("#ffffff", "#ffffff"),
    toolText: dynamic("#475569", "#a1a1aa"),
    toolTextStrong: dynamic("#334155", "#d4d4d8"),
    toolWarning: dynamic("#a16207", "#fbbf24"),
    toolWarningStrong: dynamic("#92400e", "#fcd34d"),
    toolWarningDeep: dynamic("#713f12", "#fde68a"),
    toastBackground: dynamic("rgba(24,24,27,0.62)", "rgba(42,42,46,0.68)"),
    toastText: dynamic("#ffffff", "#f5f5f6"),
    surfaceTranslucent: dynamic("rgba(244,244,246,0.92)", "rgba(35,35,38,0.92)"),
    // Chat bubbles sit on the chat list's secondary background, so the
    // assistant panel is lifted a step above it and the user bubble a step
    // above that, instead of using pure black/white.
    chatAssistantBubble: dynamic("#ffffff", "#232327"),
    chatUserBubble: dynamic("#ececef", "#313138"),
    onPrimaryTrack: dynamic("rgba(255,255,255,0.3)", "rgba(24,24,27,0.2)"),
    shadow: dynamic("#18181b", "#000000"),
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
