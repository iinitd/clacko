import { requireOptionalNativeModule } from "expo-modules-core";

/**
 * The window tint drives every native selection surface: text selection in chat,
 * the caret in text fields, switches and alert buttons. The document WebView has
 * its own tint prop, but everything UIKit draws follows this one.
 */
interface ClackoAppearanceNativeModule {
  /**
   * Sets a dynamic window tint: `light` in light appearance, `dark` in dark
   * appearance. Both are `#rrggbb` strings.
   */
  setSelectionTint(light: string, dark: string): void;
}

const nativeModule = requireOptionalNativeModule<ClackoAppearanceNativeModule>(
  "ClackoAppearance",
);

export function setSelectionTint(light: string, dark: string): void {
  nativeModule?.setSelectionTint(light, dark);
}
