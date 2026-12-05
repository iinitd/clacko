import { useEffect, useRef } from "react";
import {
  Animated,
  Easing,
  Platform,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { useTheme } from "../styles/use-appearance";

/**
 * The app's loading ring: a thin circle with the top and right arcs in the
 * accent colour. It replaces React Native's default ActivityIndicator (the
 * "菊花") so every loading spot shares the same quieter visual language.
 *
 * The remaining arc is a track that keeps the ring readable while it turns. It
 * follows the ring colour when one is given (a pale version of the same hue)
 * instead of sitting there as an unrelated grey.
 */
function translucent(color: import("react-native").ColorValue, alpha: number): string | null {
  if (typeof color !== "string") return null;
  const match = /^#([0-9a-f]{6})$/i.exec(color);
  if (!match) return null;
  const value = parseInt(match[1]!, 16);
  const red = (value >> 16) & 255;
  const green = (value >> 8) & 255;
  const blue = value & 255;
  return `rgba(${red},${green},${blue},${alpha})`;
}

export function RingSpinner({
  size = 14,
  tone = "primary",
  color,
  trackColor,
  strokeWidth,
  style,
}: {
  size?: number;
  tone?: "primary" | "muted";
  color?: import("react-native").ColorValue;
  trackColor?: import("react-native").ColorValue;
  strokeWidth?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const theme = useTheme();
  const ringColor =
    color ?? (tone === "muted" ? theme.palette.spinner.muted : theme.palette.spinner.primary);
  const ringTrack =
    trackColor ??
    (color ? translucent(color, 0.22) : null) ??
    theme.palette.spinner.track;
  const spin = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    spin.setValue(0);
    const animation = Animated.loop(
      Animated.timing(spin, {
        toValue: 1,
        duration: 1400,
        easing: Easing.linear,
        useNativeDriver: Platform.OS !== "web",
      }),
    );
    animation.start();
    return () => animation.stop();
  }, [spin]);

  const width = strokeWidth ?? Math.max(1.5, size / 9);
  return (
    <Animated.View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          borderWidth: width,
          borderColor: ringTrack,
          borderTopColor: ringColor,
          borderRightColor: ringColor,
          transform: [
            {
              rotate: spin.interpolate({
                inputRange: [0, 1],
                outputRange: ["0deg", "360deg"],
              }),
            },
          ],
        },
        style,
      ]}
    />
  );
}
