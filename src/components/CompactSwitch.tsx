import { useEffect, useRef, useState } from "react";
import { Animated, Pressable, StyleSheet } from "react-native";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

/**
 * Compact monochrome toggle used in lists and key editors. Unlike the native
 * switch it keeps the app's black/white palette and a fixed small size.
 */
export function CompactSwitch({
  value,
  onValueChange,
  accessibilityLabel,
  disabled,
}: {
  value: boolean;
  onValueChange: (value: boolean) => void;
  accessibilityLabel?: string;
  disabled?: boolean;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  // Mirror the prop locally so the knob reacts on the same frame as the tap,
  // before any parent/store work triggered by onValueChange.
  const [on, setOn] = useState(value);
  const slide = useRef(new Animated.Value(value ? 1 : 0)).current;

  useEffect(() => {
    setOn(value);
  }, [value]);

  useEffect(() => {
    Animated.spring(slide, {
      toValue: on ? 1 : 0,
      stiffness: 500,
      damping: 32,
      mass: 0.5,
      useNativeDriver: true,
    }).start();
  }, [on, slide]);

  const translateX = slide.interpolate({
    inputRange: [0, 1],
    outputRange: [0, 14],
  });

  return (
    <Pressable
      onPress={() => {
        if (disabled) return;
        const next = !on;
        setOn(next);
        onValueChange(next);
      }}
      hitSlop={10}
      disabled={disabled}
      accessibilityRole="switch"
      accessibilityState={{ checked: value, disabled: Boolean(disabled) }}
      accessibilityLabel={accessibilityLabel}
    >
      <Animated.View
        style={[
          styles.track,
          { backgroundColor: on ? theme.colors.primary : theme.colors.borderMuted },
        ]}
      >
        <Animated.View
          style={[
            styles.thumb,
            {
              backgroundColor: on ? theme.colors.onPrimary : "#ffffff",
              transform: [{ translateX }],
            },
          ]}
        />
      </Animated.View>
    </Pressable>
  );
}

const makeStyles = (_theme: ThemeDefinition) => StyleSheet.create({
  track: {
    width: 34,
    height: 20,
    borderRadius: 10,
    padding: 2,
    justifyContent: "center",
  },
  thumb: {
    width: 16,
    height: 16,
    borderRadius: 8,
  },
});
