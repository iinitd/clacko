import { useEffect, useMemo, useState } from "react";
import {
  Image,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { HalfSheet } from "./HalfSheet";
import { PressableRow } from "./PressableRow";
import { RingSpinner } from "./RingSpinner";
import { showToast } from "./Toast";
import { useI18n } from "../i18n";
import { THEME } from "../styles/theme";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";
import {
  LONG_IMAGE_STYLE,
  SPLIT_CARD_STYLE,
  canExportLongImage,
  canSplitImages,
  renderLongImage,
  renderSplitImages,
  saveLongImages,
  shareLongImages,
  type LongImageResult,
} from "../editor/export-long-image";
import { BANNER } from "../editor/export-banner";
import { planSlices, type ExportMetrics } from "../editor/export-slices";

type Mode = "long" | "split";

// A slice should fill the card's content window exactly: the print is `width`
// CSS points wide, so the height that matches the window's aspect is the most
// text the card can hold at full size. Measured per document rather than fixed,
// because the same card is printed from different pane widths.
const CARD_CONTENT_WIDTH =
  SPLIT_CARD_STYLE.width - SPLIT_CARD_STYLE.contentInset * 2;
const CARD_CONTENT_HEIGHT =
  SPLIT_CARD_STYLE.height -
  SPLIT_CARD_STYLE.contentInset * 2 -
  BANNER.height;

// How long the native share call may stay unanswered. Presenting a second
// modal too early makes UIKit drop the request without calling back, and this
// is what keeps that from leaving the sheet stuck behind a spinner.
const SHARE_DEADLINE_MS = 4000;

function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Export timed out.")), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * In development the sheet shows the renderer's own reason: a bare "could not
 * render" hides whether the page failed to load, the directory was rejected or
 * the print threw.
 */
function previewFailure(
  error: unknown,
  t: ReturnType<typeof useI18n>["t"],
): string {
  const base = t("editor.exportPreviewFailed");
  const detail = error instanceof Error ? error.message : String(error);
  if (__DEV__) {
    console.warn("[export]", error instanceof Error ? error.stack : error);
    return `${base}\n${detail}`;
  }
  return base;
}

export function ExportSheet({
  visible,
  onClose,
  html,
  width,
  settleMs = 300,
  getMetrics,
}: {
  visible: boolean;
  onClose: () => void;
  html: string | null;
  width: number;
  settleMs?: number;
  /** Reads block bottoms from the live WebView so JS can plan the slices. */
  getMetrics?: () => Promise<ExportMetrics | null>;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  const { width: screenWidth } = useWindowDimensions();
  const longStyle = LONG_IMAGE_STYLE;
  const cardStyle = useMemo(
    () => ({
      ...SPLIT_CARD_STYLE,
      background: theme.colors.background,
    }),
    [theme.colors.background],
  );
  const previewWidth = Math.max(
    1,
    screenWidth - THEME.spacing.lg * 2 - THEME.spacing.sm * 2,
  );
  const [mode, setMode] = useState<Mode>("long");
  const [longImage, setLongImage] = useState<LongImageResult | null>(null);
  const [slices, setSlices] = useState<LongImageResult[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"save" | "export" | null>(null);

  useEffect(() => {
    if (visible) return;
    // Drop the previous render on close so reopening never starts a split
    // against images from the last document.
    setMode("long");
    setSlices(null);
    setLongImage(null);
    setError(null);
    // An action must not stay latched across a close. The mode switch and both
    // buttons read these; a share promise that never settles used to leave the
    // whole sheet dead the next time it opened.
    setBusy(null);
    setLoading(false);
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    setMode("long");
    setSlices(null);
    setLongImage(null);
    setError(null);
    if (!html) {
      setError(t("editor.exportPreviewFailed"));
      return;
    }
    if (!canExportLongImage) {
      setError(t("editor.exportNeedsRebuild"));
      return;
    }
    let cancelled = false;
    setLoading(true);
    void renderLongImage(html, width, settleMs, longStyle)
      .then((result) => {
        if (!cancelled) setLongImage(result);
      })
      .catch((error: unknown) => {
        if (!cancelled) setError(previewFailure(error, t));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [html, longStyle, settleMs, t, visible, width]);

  useEffect(() => {
    if (!visible || mode !== "split" || slices || !longImage || !html) return;
    if (!canSplitImages) {
      setError(t("editor.exportNeedsRebuild"));
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    void (async () => {
      const metrics = getMetrics ? await getMetrics() : null;
      if (!metrics || metrics.height < 1) {
        throw new Error("No document metrics");
      }
      const target = Math.max(
        200,
        Math.round(width * (CARD_CONTENT_HEIGHT / CARD_CONTENT_WIDTH)),
      );
      const ranges = planSlices(metrics, target);
      if (__DEV__) {
        console.log(
          "[export] plan",
          JSON.stringify({
            width,
            contentHeight: metrics.height,
            target,
            ranges: ranges.length,
          }),
        );
      }
      return renderSplitImages(html, width, ranges, settleMs, cardStyle);
    })()
      .then((result) => {
        if (!cancelled) setSlices(result);
      })
      .catch((error: unknown) => {
        if (!cancelled) setError(previewFailure(error, t));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [cardStyle, getMetrics, html, longImage, mode, settleMs, slices, t, visible, width]);

  const results = useMemo<LongImageResult[]>(
    () => (mode === "split" ? slices ?? [] : longImage ? [longImage] : []),
    [longImage, mode, slices],
  );
  const canAct = results.length > 0 && !loading && !busy && !error;

  const save = async () => {
    if (!canAct) return;
    setBusy("save");
    try {
      await saveLongImages(results);
      showToast(
        results.length === 1
          ? t("editor.savedToPhotos")
          : t("editor.savedImagesToPhotos", { count: results.length }),
      );
      onClose();
    } catch {
      showToast(t("editor.saveLongImageFailed"));
    } finally {
      setBusy(null);
    }
  };

  const share = async () => {
    if (!canAct) return;
    setBusy("export");
    try {
      // The sheet is a native modal, and UIKit refuses a second presentation
      // while one is still on screen: it reports that by never calling the
      // completion, so the promise would hang. The sheet's own exit runs 200ms
      // and the modal is released right after it, so wait past that, then give
      // the native call a deadline so a refused presentation cannot latch.
      onClose();
      await new Promise((resolve) => setTimeout(resolve, 520));
      await withDeadline(shareLongImages(results), SHARE_DEADLINE_MS);
    } catch {
      showToast(t("editor.exportLongImageFailed"));
    } finally {
      setBusy(null);
    }
  };

  return (
    <HalfSheet
      visible={visible}
      title={t("editor.export")}
      onClose={onClose}
      heightRatio={0.9}
      scrollable={false}
    >
      <View style={styles.content}>
        <View style={styles.preview}>
          {loading ? (
            <View style={styles.center}>
              <RingSpinner size={18} tone="muted" />
              <Text style={styles.centerText}>
                {mode === "split"
                  ? t("editor.exportSlicing")
                  : t("editor.exportRendering")}
              </Text>
            </View>
          ) : error ? (
            <View style={styles.center}>
              <Text style={styles.centerText}>{error}</Text>
            </View>
          ) : mode === "long" && longImage ? (
            <ScrollView
              style={styles.previewScroll}
              contentContainerStyle={styles.previewContent}
            >
              <Image
                source={{ uri: longImage.uri }}
                style={[
                  styles.image,
                  {
                    width: previewWidth,
                    height: previewWidth * (longImage.height / longImage.width),
                  },
                ]}
                resizeMode="contain"
              />
            </ScrollView>
          ) : slices && slices.length > 0 ? (
            <ScrollView
              style={styles.previewScroll}
              contentContainerStyle={styles.previewContent}
            >
              {slices.map((slice, index) => (
                <View key={slice.uri} style={styles.slice}>
                  <Text style={styles.sliceLabel}>
                    {index + 1} / {slices.length}
                  </Text>
                  <Image
                    source={{ uri: slice.uri }}
                    style={[
                      styles.image,
                      {
                        width: previewWidth,
                        height: previewWidth * (slice.height / slice.width),
                      },
                    ]}
                    resizeMode="contain"
                  />
                </View>
              ))}
            </ScrollView>
          ) : null}
        </View>

        <View style={styles.modeRow}>
          <Text style={styles.modeLabel}>{t("editor.exportMode")}</Text>
          <View style={styles.segments}>
            <PressableRow
              style={[styles.segment, mode === "long" && styles.segmentActive]}
              pressedStyle={styles.segmentPressed}
              scale={false}
              haptic="selection"
              disabled={loading || busy !== null}
              accessibilityRole="button"
              accessibilityState={{ selected: mode === "long" }}
              onPress={() => {
                setMode("long");
                setError(null);
              }}
            >
              <Text
                style={[
                  styles.segmentText,
                  mode === "long" && styles.segmentTextActive,
                ]}
              >
                {t("editor.exportModeLong")}
              </Text>
            </PressableRow>
            {canSplitImages || __DEV__ ? (
              <PressableRow
                style={[styles.segment, mode === "split" && styles.segmentActive]}
                pressedStyle={styles.segmentPressed}
                scale={false}
                haptic="selection"
                disabled={loading || busy !== null}
                accessibilityRole="button"
                accessibilityState={{ selected: mode === "split" }}
                onPress={() => setMode("split")}
              >
                <Text
                  style={[
                    styles.segmentText,
                    mode === "split" && styles.segmentTextActive,
                  ]}
                >
                  {t("editor.exportModeSplit")}
                </Text>
              </PressableRow>
            ) : null}
          </View>
        </View>

        <View style={styles.footer}>
          <PressableRow
            style={[styles.button, styles.secondaryButton, !canAct && styles.buttonDisabled]}
            pressedStyle={styles.buttonPressed}
            scale={false}
            haptic="light"
            disabled={!canAct}
            accessibilityRole="button"
            accessibilityLabel={t("editor.saveLongImageToPhotos")}
            onPress={() => void save()}
          >
            <Text style={styles.secondaryText}>Save</Text>
          </PressableRow>
          <PressableRow
            style={[styles.button, styles.primaryButton, !canAct && styles.buttonDisabled]}
            pressedStyle={styles.primaryPressed}
            scale={false}
            haptic="light"
            disabled={!canAct}
            accessibilityRole="button"
            accessibilityLabel={t("editor.exportLongImage")}
            onPress={() => void share()}
          >
            <Text style={styles.primaryText}>Export</Text>
          </PressableRow>
        </View>
      </View>
    </HalfSheet>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  content: {
    flex: 1,
    minHeight: 0,
    paddingHorizontal: THEME.spacing.lg,
    paddingTop: THEME.spacing.sm,
  },
  preview: {
    flex: 1,
    minHeight: 0,
    overflow: "hidden",
    borderRadius: THEME.radii.lg,
    backgroundColor: theme.colors.backgroundSecondary,
  },
  previewScroll: {
    flex: 1,
  },
  previewContent: {
    padding: THEME.spacing.sm,
    gap: THEME.spacing.sm,
  },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: THEME.spacing.sm,
    padding: THEME.spacing.lg,
  },
  centerText: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: "center",
    color: theme.colors.textMuted,
  },
  image: {
    borderRadius: THEME.radii.md,
    backgroundColor: "#ffffff",
  },
  slice: {
    gap: 6,
  },
  sliceLabel: {
    fontSize: 11,
    fontWeight: "600",
    letterSpacing: 0.4,
    color: theme.colors.textMuted,
  },
  modeRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: THEME.spacing.md,
    paddingHorizontal: 2,
  },
  modeLabel: {
    fontSize: 13,
    color: theme.colors.textMuted,
  },
  segments: {
    flexDirection: "row",
    gap: 4,
    padding: 3,
    borderRadius: 999,
    backgroundColor: theme.colors.backgroundSecondary,
  },
  segment: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 999,
  },
  segmentActive: {
    backgroundColor: theme.colors.surface,
  },
  segmentPressed: {
    opacity: 0.7,
  },
  segmentText: {
    fontSize: 12,
    fontWeight: "500",
    color: theme.colors.textMuted,
  },
  segmentTextActive: {
    color: theme.colors.text,
  },
  footer: {
    flexDirection: "row",
    gap: THEME.spacing.sm,
    marginTop: THEME.spacing.md,
    paddingBottom: THEME.spacing.sm,
  },
  button: {
    flex: 1,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 999,
  },
  secondaryButton: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.backgroundSecondary,
  },
  primaryButton: {
    backgroundColor: theme.colors.primary,
  },
  secondaryText: {
    fontSize: 14,
    fontWeight: "600",
    color: theme.colors.text,
  },
  primaryText: {
    fontSize: 14,
    fontWeight: "600",
    color: theme.colors.onPrimary,
  },
  buttonPressed: {
    backgroundColor: theme.colors.pressed,
  },
  primaryPressed: {
    opacity: 0.85,
  },
  buttonDisabled: {
    opacity: 0.45,
  },
});
