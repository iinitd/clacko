import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { PressableRow, hapticTap } from "../components/PressableRow";
import { SettingsPane } from "./SettingsPane";
import { ProfilePane } from "./ProfilePane";
import { THEME } from "../styles/theme";
import { useI18n } from "../i18n";
import { useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

type SettingsTab = "me" | "settings";

// Same segmented control as the main Files/Chat switch: a fixed-width track so
// the pill can slide with the pager instead of snapping after the page settles.
const TAB_TRACK_WIDTH = 220;
const TAB_PADDING = 2;
const TAB_GAP = 2;
const TAB_WIDTH = (TAB_TRACK_WIDTH - TAB_PADDING * 2 - TAB_GAP) / 2;
const TAB_TRAVEL = TAB_WIDTH + TAB_GAP;

/**
 * The settings sheet's two tabs. "Me" keeps the personal side (name, usage,
 * first launch) and "Settings" keeps the app-wide controls. The pager is a
 * native horizontal ScrollView so swiping stays smooth next to the vertical
 * scrollers inside each page instead of fighting them for the gesture.
 */
export function SettingsTabsPane({
  visible,
  onSessionOpened,
}: {
  visible?: boolean;
  onSessionOpened?: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const { t } = useI18n();
  const [page, setPage] = useState(0);
  const [pageWidth, setPageWidth] = useState(0);
  const [pageHeight, setPageHeight] = useState(0);
  const scrollRef = useRef<ScrollView>(null);
  const pageX = useRef(new Animated.Value(0)).current;

  const pageRef = useRef(page);
  pageRef.current = page;

  const tabPillX = pageX.interpolate({
    inputRange: [0, Math.max(1, pageWidth)],
    outputRange: [0, TAB_TRAVEL],
    extrapolate: "clamp",
  });

  // Native scroll offset drives the pill through the same frames as the pages.
  const handleScroll = useMemo(
    () =>
      Animated.event(
        [{ nativeEvent: { contentOffset: { x: pageX } } }],
        { useNativeDriver: Platform.OS !== "web" },
      ),
    [pageX],
  );

  const goToPage = useCallback((next: number) => {
    const clamped = Math.max(0, Math.min(1, next));
    setPage(clamped);
    if (pageWidth > 0) {
      scrollRef.current?.scrollTo({ x: clamped * pageWidth, animated: true });
    }
  }, [pageWidth]);

  // The page sheet stays mounted between openings; each open starts on "Me".
  useEffect(() => {
    if (!visible) return;
    setPage(0);
    pageX.setValue(0);
    scrollRef.current?.scrollTo({ x: 0, animated: false });
  }, [pageX, visible]);

  // A rotation changes the page width. Land the scroller on the page it was
  // showing instead of keeping the offset from the old width.
  useEffect(() => {
    if (!pageWidth) return;
    const offset = pageRef.current * pageWidth;
    pageX.setValue(offset);
    scrollRef.current?.scrollTo({ x: offset, animated: false });
  }, [pageWidth, pageX]);

  const settleOnPage = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (!pageWidth) return;
    const next = Math.max(
      0,
      Math.min(1, Math.round(event.nativeEvent.contentOffset.x / pageWidth)),
    );
    setPage(next);
  };

  const tabs: Array<{ key: SettingsTab; label: string }> = [
    { key: "me", label: t("me.tab") },
    { key: "settings", label: t("common.settings") },
  ];

  return (
    <View style={styles.container}>
      <View style={styles.tabBar}>
        <View style={styles.tabSegments}>
          <Animated.View
            pointerEvents="none"
            style={[styles.tabPill, { transform: [{ translateX: tabPillX }] }]}
          />
          {tabs.map((item, index) => {
            const active = page === index;
            return (
              <PressableRow
                key={item.key}
                style={styles.tab}
                haptic="light"
                scale={false}
                pressTint={false}
                onPress={() => {
                  hapticTap("selection");
                  goToPage(index);
                }}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                accessibilityLabel={item.label}
              >
                <Text style={[styles.tabLabel, active && styles.tabLabelActive]}>
                  {item.label}
                </Text>
              </PressableRow>
            );
          })}
        </View>
      </View>
      <Animated.ScrollView
        ref={scrollRef}
        horizontal
        pagingEnabled
        bounces={false}
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={16}
        onScroll={handleScroll}
        onMomentumScrollEnd={settleOnPage}
        onScrollEndDrag={settleOnPage}
        style={styles.scroller}
        onLayout={(event) => {
          const { width, height } = event.nativeEvent.layout;
          const nextWidth = Math.round(width);
          const nextHeight = Math.round(height);
          if (nextWidth > 0 && nextWidth !== pageWidth) setPageWidth(nextWidth);
          if (nextHeight > 0 && nextHeight !== pageHeight) setPageHeight(nextHeight);
        }}
      >
        {pageWidth > 0 && pageHeight > 0 ? (
          <>
            <View style={{ width: pageWidth, height: pageHeight }}>
              <ProfilePane onSessionOpened={onSessionOpened} />
            </View>
            <View style={{ width: pageWidth, height: pageHeight }}>
              <SettingsPane />
            </View>
          </>
        ) : null}
      </Animated.ScrollView>
    </View>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  container: {
    flex: 1,
  },
  tabBar: {
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.background,
  },
  tabSegments: {
    width: TAB_TRACK_WIDTH,
    flexDirection: "row",
    gap: TAB_GAP,
    padding: TAB_PADDING,
    borderRadius: 11,
    backgroundColor: theme.colors.track,
  },
  tab: {
    flex: 1,
    height: 30,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 9,
    overflow: "hidden",
  },
  tabPill: {
    position: "absolute",
    top: TAB_PADDING,
    left: TAB_PADDING,
    width: TAB_WIDTH,
    height: 30,
    borderRadius: 9,
    backgroundColor: theme.colors.background,
    shadowColor: theme.colors.shadow,
    shadowOpacity: 0.05,
    shadowRadius: 2,
    shadowOffset: { width: 0, height: 1 },
    elevation: 1,
  },
  tabLabel: {
    fontSize: 13,
    fontWeight: "600",
    color: theme.colors.textSecondary,
  },
  tabLabelActive: {
    color: theme.colors.text,
  },
  scroller: {
    flex: 1,
    minHeight: 0,
  },
});
