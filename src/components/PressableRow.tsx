import { useRef } from "react";
import {
  Animated,
  Pressable,
  Platform,
  StyleSheet,
  type GestureResponderEvent,
  type PressableProps,
  type ViewStyle,
  type StyleProp,
} from "react-native";
import * as Haptics from "expo-haptics";
import { THEME } from "../styles/theme";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

// A native-feeling touchable: iOS gets a subtle press-down (scale 0.98 + press
// color overlay), Android gets the system ripple, web stays usable. Haptics
// fire on press-in so the hit feels instant.

type HapticFlavor = "light" | "medium" | "selection" | "warning" | "none";

export interface PressableRowProps extends Omit<PressableProps, "style" | "children"> {
  style?: StyleProp<ViewStyle>;
  pressedStyle?: StyleProp<ViewStyle>;
  haptic?: HapticFlavor;
  // Set false for inline bar icons where scale/opacity feel wrong (hero buttons
  // mostly). Scales from 1 → 0.97 by default.
  scale?: number | false;
  rippleColor?: import("react-native").ColorValue;
  /** Delay press feedback so a horizontal swipe does not flash a pressed row. */
  pressDelay?: number;
  /** Turn off the full-row iOS pressed tint (for grouped settings rows). */
  pressTint?: boolean;
  children?: React.ReactNode;
}

function trigger(flavor: HapticFlavor) {
  if (flavor === "none" || Platform.OS === "web") return;
  const mod = Haptics;
  if (flavor === "medium") void mod.impactAsync(mod.ImpactFeedbackStyle.Medium);
  else if (flavor === "selection") void mod.selectionAsync();
  else if (flavor === "warning") void mod.notificationAsync(mod.NotificationFeedbackType.Warning);
  else void mod.impactAsync(mod.ImpactFeedbackStyle.Light);
}

export function PressableRow({
  style,
  pressedStyle,
  haptic = "selection",
  scale = 0.98,
  rippleColor,
  pressDelay,
  pressTint = true,
  onPressIn,
  children,
  ...rest
}: PressableRowProps) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const anim = useRef(new Animated.Value(1)).current;
  const pressedRipple = rippleColor ?? theme.colors.ripple;

  const spring = (toValue: number) =>
    Animated.spring(anim, {
      toValue,
      useNativeDriver: Platform.OS !== "web",
      stiffness: 320,
      damping: 24,
      mass: 0.6,
    }).start();

  return (
    <Pressable
      android_ripple={{ color: pressedRipple, borderless: false }}
      unstable_pressDelay={pressDelay}
      onPressIn={(e: GestureResponderEvent) => {
        trigger(haptic);
        if (scale !== false) spring(scale);
        onPressIn?.(e);
      }}
      onPressOut={() => {
        if (scale !== false) spring(1);
      }}
      style={({ pressed }: { pressed: boolean }) => [
        style,
        // iOS: our own tint overlay. Android: ripple provides the hint, no tint
        // (double-feedback feels dirty).
        pressed && Platform.OS === "ios" && pressTint ? styles.iosPressed : null,
        pressed ? pressedStyle : null,
      ]}
      {...rest}
    >
      {scale !== false ? (
        <Animated.View style={{ transform: [{ scale: anim }] }}>{children}</Animated.View>
      ) : (
        children
      )}
    </Pressable>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  iosPressed: {
    backgroundColor: theme.colors.pressed,
  },
});

// Convenience for one-off haptic-only events (e.g. opening a drawer via swipe).
export function hapticTap(flavor: HapticFlavor = "light") {
  trigger(flavor);
}

/**
 * The send "clack": one crisp, short tick at the moment a message leaves the
 * composer. Rigid is the sharpest impact, so it reads as a key landing rather
 * than the softer press feedback.
 */
export function hapticClack() {
  if (Platform.OS === "web") return;
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Rigid).catch(() => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  });
}
