import { requireOptionalNativeModule } from "expo-modules-core";

/**
 * The window tint drives every native selection surface: text selection in chat,
 * the caret in text fields, switches and alert buttons. The document WebView has
 * its own tint prop, but everything UIKit draws follows this one.
 */
interface ClackoAppearanceNativeModule {
  /** Set a concrete window tint (`#rrggbb`). */
  setWindowTint?(color: string): void;
  /**
   * Old build: a dynamic tint for the two system appearances. Kept so a JS
   * update does not require rebuilding the native client.
   */
  setSelectionTint?(light: string, dark: string): void;
}

const nativeModule = requireOptionalNativeModule<ClackoAppearanceNativeModule>(
  "ClackoAppearance",
);

/**
 * Applies the tint for the theme in effect. Call again on every theme change:
 * UIKit has no theme dimension, the app resolves the colour itself.
 */
export function setSelectionTint(color: string): void {
  if (nativeModule?.setWindowTint) {
    nativeModule.setWindowTint(color);
    return;
  }
  // Older native build: the same colour in both appearances resolves to this
  // theme's exact colour whichever appearance UIKit reports.
  nativeModule?.setSelectionTint?.(color, color);
}
