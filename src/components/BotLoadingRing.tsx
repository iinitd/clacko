import { useEffect, useRef, useState } from "react";
import { Animated, Easing, Platform, StyleSheet } from "react-native";
import { RingSpinner } from "./RingSpinner";

const NATIVE = Platform.OS !== "web";

/**
 * The bot avatar's running ring. Appears by scaling/fading in and exits with a
 * short scale/fade out instead of popping away when the turn finishes.
 */
export function BotLoadingRing({
  visible,
  size = 48,
  strokeWidth = 2.5,
  duration = 2400,
}: {
  visible: boolean;
  size?: number;
  strokeWidth?: number;
  duration?: number;
}) {
  const progress = useRef(new Animated.Value(0)).current;
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    progress.stopAnimation();
    if (visible) {
      setMounted(true);
      Animated.timing(progress, {
        toValue: 1,
        duration: 220,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: NATIVE,
      }).start();
      return;
    }
    if (!mounted) return;
    Animated.timing(progress, {
      toValue: 0,
      duration: 180,
      easing: Easing.in(Easing.cubic),
      useNativeDriver: NATIVE,
    }).start(({ finished }) => {
      if (finished) setMounted(false);
    });
  }, [progress, visible]);

  if (!visible && !mounted) return null;

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.ring,
        {
          width: size,
          height: size,
          opacity: progress,
          transform: [
            {
              scale: progress.interpolate({
                inputRange: [0, 1],
                outputRange: [0.84, 1],
              }),
            },
          ],
        },
      ]}
    >
      <RingSpinner size={size} strokeWidth={strokeWidth} duration={duration} />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  ring: {
    position: "absolute",
    top: 0,
    left: 0,
  },
});
