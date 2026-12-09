import type { ComponentType, ReactNode } from "react";
import { View, type ViewProps } from "react-native";
import { requireNativeModule, requireNativeViewManager } from "expo-modules-core";

export interface TapSurfaceProps extends ViewProps {
  /** A quick tap on the surface, in the surface's own coordinates. */
  onTap?: (event: { nativeEvent: { x: number; y: number } }) => void;
  children?: ReactNode;
}

/**
 * The iOS tap surface reports a tap without cancelling the touch, which is the
 * only way a WebView can both page on a tap and keep long-press text selection.
 * A build without the module (or another platform) falls back to a plain view;
 * the page script's own listeners then handle taps.
 */
function loadTapSurface(): ComponentType<TapSurfaceProps> | null {
  try {
    requireNativeModule("ClackoTap");
    return requireNativeViewManager<TapSurfaceProps>("ClackoTap");
  } catch {
    return null;
  }
}

const NativeTapSurface = loadTapSurface();

export const hasNativeTapSurface = NativeTapSurface !== null;

export const TapSurface: ComponentType<TapSurfaceProps> =
  NativeTapSurface ?? (View as ComponentType<TapSurfaceProps>);
