// The theme registry: one palette per appearance. Everything that needs to
// know a colour at render time reads it from here.
//
// Adding a theme:
//   1. add the name to `ThemeName`, then a `ThemeDefinition` with a full
//      palette (`colors` and the non-style values below it);
//   2. add it to `THEMES` — the compiler lists any missing palette field;
//   3. add its document CSS to `DOCUMENT_THEME_CSS` (editor-doc-css.ts) if the
//      reading surface needs more than the light rules.
//
// Component styles read the palette through `useThemedStyles`, so a new entry
// reaches them without touching the component.
//
// Values are plain strings on purpose: styles are built per theme at render
// time, so the palette does not depend on a native light/dark mechanism.

import type { MessageKey } from "../i18n";

export type ThemeName = "light" | "dark";

/** Every colour the UI can ask for, per appearance. */
export interface ThemeColors {
  primary: string;
  primaryLight: string;
  /** Bright yellow used for the primary send action. */
  signature: string;
  onSignature: string;
  accent: string;
  accentSoft: string;
  background: string;
  backgroundSecondary: string;
  surface: string;
  /** Grey desktop canvas behind the mobile card pages (slightly deeper than surface). */
  canvas: string;
  border: string;
  borderSoft: string;
  borderMuted: string;
  text: string;
  textSecondary: string;
  textMuted: string;
  textSubtle: string;
  onPrimary: string;
  onAccent: string;
  annotation: string;
  annotationBorder: string;
  selectionFill: string;
  success: string;
  successSoft: string;
  successSoftTranslucent: string;
  successBorder: string;
  successText: string;
  successControl: string;
  error: string;
  errorSoft: string;
  errorBorder: string;
  errorText: string;
  warning: string;
  warningSoft: string;
  warningText: string;
  favorite: string;
  favoriteSoft: string;
  overlay: string;
  overlaySoft: string;
  overlayStrong: string;
  pressed: string;
  pressedStrong: string;
  ripple: string;
  track: string;
  iconDisabled: string;
  iconDisabledSoft: string;
  iconDisabledMedium: string;
  activityMuted: string;
  pinInactive: string;
  imageBackdrop: string;
  imageControl: string;
  imageControlBorder: string;
  textOnImage: string;
  toolText: string;
  toolTextStrong: string;
  toolWarning: string;
  toolWarningStrong: string;
  toolWarningDeep: string;
  toastBackground: string;
  toastText: string;
  surfaceTranslucent: string;
  chatAssistantBubble: string;
  chatUserBubble: string;
  onPrimaryTrack: string;
  shadow: string;
}

/**
 * Colours that cannot travel through a normal style prop (SVG stops, WebView
 * tint, the status ring drawn with border colours, the reading themes injected
 * into a WebView) live here too, so they follow the same palette.
 */
export interface ThemePalette {
  colors: ThemeColors;
  statusDotRing: string;
  spinner: { primary: string; muted: string; track: string };
  selectionTint: string;
  favoriteRamp: readonly string[];
  chat: { glow: string; glowStops: readonly number[]; sendFill: string };
  epub: { background: string; text: string };
}

export interface ThemeDefinition {
  name: ThemeName;
  /** Which native appearance this builds on. */
  mode: "light" | "dark";
  /** Settings label. */
  labelKey: MessageKey;
  /** Shorthand for `palette.colors`, the value components style against. */
  colors: ThemeColors;
  palette: ThemePalette;
}

const lightColors: ThemeColors = {
  primary: "#18181b",
  primaryLight: "#3f3f46",
  signature: "#ffe600",
  onSignature: "#18181b",
  accent: "#5b5bd6",
  accentSoft: "#eeeefe",
  background: "#ffffff",
  backgroundSecondary: "#fafafa",
  surface: "#f4f4f5",
  canvas: "#ececef",
  border: "rgba(128,128,128,0.22)",
  borderSoft: "rgba(128,128,128,0.18)",
  borderMuted: "rgba(128,128,128,0.25)",
  text: "#18181b",
  textSecondary: "#71717a",
  textMuted: "#a1a1aa",
  textSubtle: "#b3b3bc",
  onPrimary: "#ffffff",
  onAccent: "#ffffff",
  annotation: "#fef08a",
  annotationBorder: "#eab308",
  selectionFill: "rgba(250,204,21,0.18)",
  success: "#22c55e",
  successSoft: "#ecfdf5",
  successSoftTranslucent: "rgba(236,253,245,0.92)",
  successBorder: "#86efac",
  successText: "#065f46",
  successControl: "rgba(255,255,255,0.72)",
  error: "#ef4444",
  errorSoft: "#fef2f2",
  errorBorder: "#fecaca",
  errorText: "#b91c1c",
  warning: "#f59e0b",
  warningSoft: "#fef7d6",
  warningText: "#8a6100",
  favorite: "#18181b",
  favoriteSoft: "rgba(24,24,27,0.06)",
  overlay: "rgba(15,23,42,0.32)",
  overlaySoft: "rgba(15,23,42,0.18)",
  overlayStrong: "rgba(15,23,42,0.82)",
  pressed: "rgba(15,23,42,0.04)",
  pressedStrong: "rgba(15,23,42,0.06)",
  ripple: "rgba(24,24,27,0.06)",
  track: "rgba(118,118,128,0.09)",
  iconDisabled: "rgba(148,163,184,0.5)",
  iconDisabledSoft: "rgba(148,163,184,0.2)",
  iconDisabledMedium: "rgba(148,163,184,0.4)",
  activityMuted: "#c6c6ce",
  pinInactive: "rgba(161,161,170,0.55)",
  imageBackdrop: "#0f172a",
  imageControl: "rgba(255,255,255,0.16)",
  imageControlBorder: "rgba(255,255,255,0.6)",
  textOnImage: "#ffffff",
  toolText: "#475569",
  toolTextStrong: "#334155",
  toolWarning: "#a16207",
  toolWarningStrong: "#92400e",
  toolWarningDeep: "#713f12",
  toastBackground: "rgba(24,24,27,0.62)",
  toastText: "#ffffff",
  surfaceTranslucent: "rgba(244,244,246,0.92)",
  chatAssistantBubble: "#ffffff",
  chatUserBubble: "#ececef",
  onPrimaryTrack: "rgba(255,255,255,0.3)",
  shadow: "#18181b",
};

const darkColors: ThemeColors = {
  primary: "#f5f5f6",
  primaryLight: "#d4d4d8",
  signature: "#ffd60a",
  onSignature: "#18181b",
  accent: "#818cf8",
  accentSoft: "#1e1b4b",
  background: "#17171a",
  backgroundSecondary: "#1c1c20",
  surface: "#29292e",
  canvas: "#202024",
  border: "rgba(128,128,128,0.22)",
  borderSoft: "rgba(128,128,128,0.18)",
  borderMuted: "rgba(128,128,128,0.25)",
  text: "#e4e4e7",
  textSecondary: "#b0b0b8",
  textMuted: "#85858e",
  textSubtle: "#74747d",
  onPrimary: "#121214",
  onAccent: "#121214",
  annotation: "#713f12",
  annotationBorder: "#facc15",
  selectionFill: "rgba(250,204,21,0.10)",
  success: "#4ade80",
  successSoft: "#052e16",
  successSoftTranslucent: "rgba(5,46,22,0.92)",
  successBorder: "#166534",
  successText: "#86efac",
  successControl: "rgba(134,239,172,0.14)",
  error: "#f87171",
  errorSoft: "#450a0a",
  errorBorder: "#7f1d1d",
  errorText: "#fca5a5",
  warning: "#fbbf24",
  warningSoft: "#3f2d05",
  warningText: "#fbbf24",
  favorite: "#f5f5f6",
  favoriteSoft: "rgba(255,255,255,0.06)",
  overlay: "rgba(0,0,0,0.55)",
  overlaySoft: "rgba(0,0,0,0.45)",
  overlayStrong: "rgba(0,0,0,0.86)",
  pressed: "rgba(255,255,255,0.06)",
  pressedStrong: "rgba(255,255,255,0.09)",
  ripple: "rgba(255,255,255,0.1)",
  track: "rgba(120,120,128,0.24)",
  iconDisabled: "rgba(113,113,122,0.55)",
  iconDisabledSoft: "rgba(113,113,122,0.28)",
  iconDisabledMedium: "rgba(113,113,122,0.5)",
  activityMuted: "#52525b",
  pinInactive: "rgba(161,161,170,0.45)",
  imageBackdrop: "#000000",
  imageControl: "rgba(0,0,0,0.4)",
  imageControlBorder: "rgba(255,255,255,0.5)",
  textOnImage: "#ffffff",
  toolText: "#a1a1aa",
  toolTextStrong: "#d4d4d8",
  toolWarning: "#fbbf24",
  toolWarningStrong: "#fcd34d",
  toolWarningDeep: "#fde68a",
  toastBackground: "rgba(42,42,46,0.68)",
  toastText: "#f5f5f6",
  surfaceTranslucent: "rgba(35,35,38,0.92)",
  chatAssistantBubble: "#232327",
  chatUserBubble: "#313138",
  onPrimaryTrack: "rgba(24,24,27,0.2)",
  shadow: "#000000",
};

export const LIGHT_THEME: ThemeDefinition = {
  name: "light",
  mode: "light",
  labelKey: "settings.appearanceLight",
  colors: lightColors,
  palette: {
    colors: lightColors,
    statusDotRing: "#ffffff",
    spinner: {
      primary: "#18181b",
      muted: "#b3b3bc",
      track: "rgba(148,163,184,0.22)",
    },
    selectionTint: "#EAB308",
    favoriteRamp: ["#09090b", "#27272a", "#3f3f46", "#71717a"],
    chat: {
      glow: "#0f172a",
      glowStops: [0.17, 0.08, 0.02],
      sendFill: "rgba(255,255,255,0.8)",
    },
    epub: { background: "#fafafa", text: "#18181b" },
  },
};

export const DARK_THEME: ThemeDefinition = {
  name: "dark",
  mode: "dark",
  labelKey: "settings.appearanceDark",
  colors: darkColors,
  palette: {
    colors: darkColors,
    statusDotRing: "#17171a",
    spinner: {
      primary: "#f5f5f6",
      muted: "#74747d",
      track: "rgba(161,161,170,0.3)",
    },
    selectionTint: "#FACC15",
    favoriteRamp: ["#fafafa", "#e4e4e7", "#a1a1aa", "#71717a"],
    chat: {
      glow: "#ffffff",
      glowStops: [0.07, 0.035, 0.012],
      sendFill: "rgba(35,35,39,0.8)",
    },
    epub: { background: "#17171a", text: "#e4e4e7" },
  },
};

export const THEMES: Record<ThemeName, ThemeDefinition> = {
  light: LIGHT_THEME,
  dark: DARK_THEME,
};

/** Every selectable theme, in Settings order. */
export const THEME_NAMES = Object.keys(THEMES) as ThemeName[];

export function isThemeName(value: unknown): value is ThemeName {
  return typeof value === "string" && value in THEMES;
}
