import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Animated,
  Easing,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { Icon } from "./Icon";
import { PressableRow, hapticTap } from "./PressableRow";
import { THEME } from "../styles/theme";
import { useI18n } from "../i18n";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

/**
 * A half-height sheet that slides up from the bottom. Used for reading the full
 * text behind a clamped transcript row (reasoning, tool steps) without leaving
 * the conversation.
 */
export function HalfSheet({
  visible,
  title,
  onClose,
  children,
  scrollToEndOnOpen = false,
  stickyHeaderIndices,
  headerActions,
  heightRatio = 0.75,
  scrollable = true,
  fitContent = false,
}: {
  visible: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Progress sheets read newest-last; a text sheet starts at the top. */
  scrollToEndOnOpen?: boolean;
  /** Pin the given children while the rest of the sheet scrolls. */
  stickyHeaderIndices?: number[];
  /** Buttons shown in the title bar, before the close button. */
  headerActions?: ReactNode;
  /** Share of the screen height the sheet takes. */
  heightRatio?: number;
  /**
   * Off when the content scrolls itself (a list that virtualises its rows):
   * nesting it inside this sheet's ScrollView would break that.
   */
  scrollable?: boolean;
  /**
   * Size the sheet to its content instead of always taking `heightRatio` of
   * the screen. A short body then ends where it ends rather than leaving a
   * blank panel below it; `heightRatio` stays the cap, and longer content
   * still scrolls inside the same sheet.
   */
  fitContent?: boolean;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  const { height } = useWindowDimensions();
  // The slide distance stays the full share even when the sheet ends up
  // shorter: it is only the starting offset below the screen, so resizing the
  // sheet while it rises cannot make the transform jump.
  const maxSheetHeight = Math.round(height * heightRatio);
  const minSheetHeight = Math.min(maxSheetHeight, 240);
  const [contentHeight, setContentHeight] = useState(0);
  const [chromeHeight, setChromeHeight] = useState(0);
  const sheetHeight =
    fitContent && contentHeight > 0 && chromeHeight > 0
      ? Math.min(
          maxSheetHeight,
          Math.max(
            minSheetHeight,
            chromeHeight + contentHeight + THEME.spacing.xl,
          ),
        )
      : maxSheetHeight;
  const scrollRef = useRef<ScrollView>(null);
  const userTookOver = useRef(false);

  // The sheet rises from the bottom on its own animation: Modal's built-in
  // "slide" would drag the dimming layer up with it, which reads as a black
  // panel climbing the screen.
  const [mounted, setMounted] = useState(visible);
  const progress = useRef(new Animated.Value(0)).current;
  const closingRef = useRef(false);

  useEffect(() => {
    if (!visible) return;
    closingRef.current = false;
    setMounted(true);
    Animated.timing(progress, {
      toValue: 1,
      duration: 260,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, [visible, progress]);

  // Closing through the sheet's own controls starts the animation in the touch
  // handler: going through a state update first adds a frame of delay, and more
  // when the transcript is busy streaming.
  const closeNow = () => {
    if (closingRef.current) return;
    closingRef.current = true;
    Animated.timing(progress, {
      toValue: 0,
      duration: 200,
      easing: Easing.in(Easing.cubic),
      useNativeDriver: true,
    }).start(() => {
      closingRef.current = false;
      setMounted(false);
    });
    onClose();
  };

  // Closing from the outside (the parent flipped `visible`) still animates out.
  useEffect(() => {
    if (visible || !mounted || closingRef.current) return;
    Animated.timing(progress, {
      toValue: 0,
      duration: 200,
      easing: Easing.in(Easing.cubic),
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished) setMounted(false);
    });
  }, [visible, mounted, progress]);

  useEffect(() => {
    userTookOver.current = false;
    if (!visible || !scrollToEndOnOpen) return;
    // One jump per open, so the newest step is in view. Never again while the
    // sheet stays open: streaming steps keep changing the content height, and
    // following them would drag a reader who has scrolled up back down. Any
    // touch on the list cancels the remaining retries.
    const timers = [0, 50, 120, 250].map((delay) =>
      setTimeout(() => {
        if (userTookOver.current) return;
        scrollRef.current?.scrollToEnd({ animated: false });
      }, delay),
    );
    return () => timers.forEach(clearTimeout);
  }, [visible, scrollToEndOnOpen]);
  if (!mounted) return null;

  const translateY = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [maxSheetHeight, 0],
  });

  return (
    <Modal visible transparent animationType="none" onRequestClose={closeNow}>
      <View style={styles.overlay}>
        <Animated.View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, styles.scrim, { opacity: progress }]}
        />
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={() => {
            hapticTap("light");
            closeNow();
          }}
          accessibilityRole="button"
          accessibilityLabel={t("common.close")}
        />
        <Animated.View
          style={[
            styles.sheet,
            { height: sheetHeight, transform: [{ translateY }] },
          ]}
        >
          <View
            onLayout={(event) => {
              const next = Math.ceil(event.nativeEvent.layout.height);
              if (next !== chromeHeight) setChromeHeight(next);
            }}
          >
            <View style={styles.handle} />
            <View style={styles.header}>
              <Text style={styles.title} numberOfLines={1}>
                {title}
              </Text>
              {headerActions}
              <PressableRow
                style={styles.close}
                onPress={closeNow}
                haptic="light"
                accessibilityLabel={t("common.close")}
              >
                <Icon name="close" size={18} color={theme.colors.textSecondary} />
              </PressableRow>
            </View>
          </View>
          {scrollable ? (
            <ScrollView
              ref={scrollRef}
              contentContainerStyle={styles.content}
              stickyHeaderIndices={stickyHeaderIndices}
              keyboardShouldPersistTaps="handled"
              automaticallyAdjustKeyboardInsets
              onContentSizeChange={
                fitContent
                  ? (_contentWidth, contentHeightNext) => {
                      const next = Math.ceil(contentHeightNext);
                      if (next !== contentHeight) setContentHeight(next);
                    }
                  : undefined
              }
              onScrollBeginDrag={() => {
                userTookOver.current = true;
              }}
              onTouchStart={() => {
                userTookOver.current = true;
              }}
            >
              {children}
            </ScrollView>
          ) : (
            <View style={styles.plainContent}>{children}</View>
          )}
        </Animated.View>
      </View>
    </Modal>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: "flex-end",
  },
  scrim: {
    backgroundColor: theme.colors.overlay,
  },
  sheet: {
    backgroundColor: theme.colors.background,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingBottom: THEME.spacing.xl,
    shadowColor: theme.colors.shadow,
    shadowOffset: { width: 0, height: -8 },
    shadowOpacity: 0.12,
    shadowRadius: 20,
    elevation: 16,
  },
  handle: {
    alignSelf: "center",
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: theme.colors.border,
    marginTop: THEME.spacing.sm,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: THEME.spacing.lg,
    paddingVertical: THEME.spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.border,
  },
  title: {
    flex: 1,
    fontSize: 15,
    fontWeight: "600",
    color: theme.colors.text,
  },
  close: {
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
  },
  plainContent: {
    flex: 1,
    minHeight: 0,
  },
  content: {
    paddingHorizontal: THEME.spacing.lg,
    paddingTop: THEME.spacing.md,
  },
});
