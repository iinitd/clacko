import { useEffect, useRef } from "react";
import {
  Animated,
  Easing,
  Platform,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { THEME } from "../styles/theme";

/**
 * The app's loading ring: a thin circle with the top and right arcs in the
 * accent colour. It replaces React Native's default ActivityIndicator (the
 * "菊花") so every loading spot shares the same quieter visual language.
 */
export function RingSpinner({
  size = 14,
  color = THEME.colors.primary,
  trackColor = THEME.colors.spinnerTrack,
  strokeWidth,
  style,
}: {
  size?: number;
  color?: import("react-native").ColorValue;
  trackColor?: import("react-native").ColorValue;
  strokeWidth?: number;
  style?: StyleProp<ViewStyle>;
}) {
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
          borderColor: trackColor,
          borderTopColor: color,
          borderRightColor: color,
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
