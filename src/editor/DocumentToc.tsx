import { useEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  Easing,
  Platform,
  Pressable,
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
} from "react-native";

import type { DocumentHeading } from "./file-content";
import { Icon } from "../components/Icon";
import { hapticTap } from "../components/PressableRow";
import { ExportAction } from "../components/ExportAction";
import { THEME } from "../styles/theme";
import { useEditorStore } from "../stores/editor-store";
import { useCompactLayout } from "../hooks/use-compact-layout";
import { dismissKeyboard } from "../utils/dismiss-keyboard";
import { fileContentToHtml } from "./file-content";
import { hasImageMarkers, placeholderDocumentImages, resolveDocumentImages } from "./resolve-doc-images";
import { useFilesStore } from "../stores/files-store";
import { useI18n } from "../i18n";
import { useTheme, useThemedStyles, type ThemeDefinition } from "../styles/use-appearance";

/**
 * The document title bar. On the mobile shell, tapping the title toggles the
 * table-of-contents drawer built from the document's headings, and the right
 * button minimizes the document back to the workspace file browser. On the
 * desktop panes the right button keeps toggling the outline and the document
 * actions (share / screenshot) live in the same panel.
 *
 * Selecting a heading scrolls the editor to it (the parent wires `onSelect` to
 * a platform-specific scroll).
 */
export function DocumentToc({
  title,
  headings,
  open,
  onToggle,
  onSelect,
  onExport,
  onShare,
}: {
  title: string;
  headings: DocumentHeading[];
  open: boolean;
  onToggle: () => void;
  onSelect: (index: number) => void;
  /**
   * Renders the document panel's action row. Omitted for renderers that cannot
   * produce a long image (EPUB, PDF, image). Opens the screenshot sheet, which
   * is the image export flow.
   */
  onExport?: () => void;
  /** Hands the document to the system share sheet. */
  onShare?: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { t } = useI18n();
  const compact = useCompactLayout();
  const hasToc = headings.length > 0;
  const documentPath = useEditorStore((state) => state.documentPath);
  const documentView = useEditorStore((state) => state.documentView);
  const sourceText = useEditorStore((state) => state.sourceText);
  const hasSource = Boolean(documentPath && sourceText !== null);

  const showPreview = () => {
    if (!documentPath) return;
    const store = useEditorStore.getState();
    // Unsaved edits are what the reader means by "the document"; preview the
    // buffer, not the last saved copy.
    const raw = store.sourceDraft ?? store.sourceText ?? "";
    store.setDocumentView("preview");
    const html = fileContentToHtml(documentPath, raw);
    // The framed preview keeps the page's own markup, so its images are not
    // part of the editor's asset pipeline; paint the frame first (text appears
    // immediately) and swap in the inlined images once they have been read.
    if (!hasImageMarkers(html)) {
      store.reloadContent(html);
      return;
    }
    store.reloadContent(placeholderDocumentImages(html));
    const cwd = useFilesStore.getState().cwd;
    void resolveDocumentImages(cwd, html).then((resolved) => {
      const current = useEditorStore.getState();
      if (current.documentPath !== documentPath || current.documentView !== "preview") return;
      current.reloadContent(resolved);
    });
  };

  const toggleView = () => {
    const store = useEditorStore.getState();
    if (store.documentView === "source") showPreview();
    else store.setDocumentView("source");
  };

  // Indent nested headings relative to the shallowest heading present, so a doc
  // whose top level is h2 still starts flush-left.
  const minLevel = useMemo(
    () => (hasToc ? Math.min(...headings.map((h) => h.level)) : 1),
    [headings, hasToc],
  );
  // Weight only carries meaning when the outline actually has depths: a flat
  // list reads better in regular weight than as a wall of bold titles.
  const hasNesting = useMemo(
    () => headings.some((h) => h.level > minLevel),
    [headings, minLevel],
  );
  // A document panel always has the export action for Markdown/code. For
  // renderers that only ever had an outline (EPUB, image, PDF), keep the old
  // trigger and the old outline-only panel untouched.
  const hasActions = Boolean(onExport || onShare);
  const canToggleToc = hasToc || hasActions;
  const toggleToc = () => {
    if (!canToggleToc) return;
    hapticTap("light");
    // The outline drops into the document card; on small screens an open
    // keyboard would shrink the card enough to clip the panel, so fold the
    // keyboard first (only when opening).
    if (!open) dismissKeyboard();
    onToggle();
  };
  // Collapsing a document goes back to the file browser; an open outline panel
  // belongs to the document and must not reappear when it is restored.
  // The dropdown animates both ways: the panel stays mounted while it slides
  // back up and fades out, and reopening mid-close reverses smoothly.
  const [panelMounted, setPanelMounted] = useState(open);
  const panelProgress = useRef(new Animated.Value(open ? 1 : 0)).current;
  useEffect(() => {
    const useNativeDriver = Platform.OS !== "web";
    if (open) {
      setPanelMounted(true);
      Animated.timing(panelProgress, {
        toValue: 1,
        duration: 170,
        easing: Easing.out(Easing.cubic),
        useNativeDriver,
      }).start();
      return;
    }
    Animated.timing(panelProgress, {
      toValue: 0,
      duration: 130,
      easing: Easing.in(Easing.cubic),
      useNativeDriver,
    }).start(({ finished }) => {
      if (finished) setPanelMounted(false);
    });
  }, [open, panelProgress]);

  const minimize = () => {
    hapticTap("light");
    dismissKeyboard();
    if (open) onToggle();
    useEditorStore.getState().minimizeDocument();
  };

  return (
    <View style={styles.wrap}>
      {compact ? (
        // Mobile: minimize on the left, the preview/source toggle (when the
        // file has editable source) on the right; the title itself drops down
        // the outline.
        <Pressable
          style={({ pressed }) => [styles.viewButton, pressed && styles.filesButtonPressed]}
          onPress={minimize}
          accessibilityRole="button"
          accessibilityLabel={t("editor.minimizeDocument")}
        >
          <Icon
            name="minimize"
            size={18}
            strokeWidth={1.5}
            color={theme.colors.textSubtle}
          />
        </Pressable>
      ) : hasSource ? (
        <Pressable
          style={({ pressed }) => [styles.viewButton, pressed && styles.filesButtonPressed]}
          onPress={() => {
            hapticTap("light");
            toggleView();
          }}
          accessibilityRole="button"
          accessibilityLabel={
            documentView === "source" ? t("editor.showPreview") : t("editor.closePreview")
          }
          accessibilityState={{ selected: documentView === "source" }}
        >
          <Icon
            name={documentView === "source" ? "eye" : "eye-off"}
            size={18}
            color={theme.colors.textMuted}
          />
        </Pressable>
      ) : null}
      <TouchableOpacity
        style={styles.titleBar}
        activeOpacity={canToggleToc ? 0.6 : 1}
        onPress={canToggleToc ? toggleToc : undefined}
        accessibilityRole={canToggleToc ? "button" : undefined}
        accessibilityLabel={canToggleToc ? t("editor.outline") : undefined}
        accessibilityState={canToggleToc ? { expanded: open } : undefined}
      >
        <View style={styles.titleRow} pointerEvents="none">
          <Text style={styles.titleText} numberOfLines={1}>
            {title}
          </Text>
          {canToggleToc ? (
            // Laid out outside the centring box: the name should sit on the
            // screen's centre line, and the caret hanging off its right edge
            // must not pull it left.
            <View style={styles.titleCaret}>
              <Icon name="toc" size={16} color={theme.colors.textMuted} />
            </View>
          ) : null}
        </View>
      </TouchableOpacity>

      {compact ? (
        hasSource ? (
          <Pressable
            style={({ pressed }) => [styles.tocButton, pressed && styles.filesButtonPressed]}
            onPress={() => {
              hapticTap("light");
              toggleView();
            }}
            accessibilityRole="button"
            accessibilityLabel={
              documentView === "source" ? t("editor.showPreview") : t("editor.closePreview")
            }
            accessibilityState={{ selected: documentView === "source" }}
          >
            <Icon
              name={documentView === "source" ? "eye" : "eye-off"}
              size={18}
              strokeWidth={1.5}
              color={theme.colors.textSubtle}
            />
          </Pressable>
        ) : null
      ) : canToggleToc ? (
        // Desktop panes keep the outline/details trigger on the right.
        <Pressable
          style={({ pressed }) => [styles.tocButton, pressed && styles.filesButtonPressed]}
          onPress={toggleToc}
          accessibilityRole="button"
          accessibilityLabel={
            hasActions ? t("editor.documentInfo") : "Toggle table of contents"
          }
          accessibilityState={{ expanded: open }}
        >
          <Icon
            name={hasActions ? "more" : "list"}
            size={19}
            color={open ? theme.colors.text : theme.colors.textMuted}
          />
        </Pressable>
      ) : null}

      {panelMounted && canToggleToc ? (
        <Animated.View
          pointerEvents={open ? "auto" : "none"}
          style={[
            styles.tocPanel,
            hasActions && styles.documentPanel,
            {
              opacity: panelProgress,
              transform: [
                {
                  translateY: panelProgress.interpolate({
                    inputRange: [0, 1],
                    outputRange: [-6, 0],
                  }),
                },
              ],
            },
          ]}
        >
          {hasToc ? (
            <>
              {hasActions ? (
                <Text style={styles.sectionLabel}>{t("editor.outline")}</Text>
              ) : null}
              <ScrollView
                style={styles.tocScroll}
                contentContainerStyle={styles.tocContent}
                keyboardShouldPersistTaps="handled"
              >
                {headings.map((h) => (
                  <TouchableOpacity
                    key={h.index}
                    style={[
                      styles.tocRow,
                      { paddingLeft: THEME.spacing.lg + 8 + (h.level - minLevel) * 16 },
                    ]}
                    activeOpacity={0.6}
                    onPress={() => {
                      hapticTap("selection");
                      onSelect(h.index);
                    }}
                  >
                    <Text
                      style={[
                        styles.tocText,
                        h.level <= minLevel
                          ? hasNesting
                            ? styles.tocTextTop
                            : styles.tocTextFlat
                          : styles.tocTextNested,
                      ]}
                      numberOfLines={1}
                    >
                      {h.text}
                    </Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
            </>
          ) : hasActions ? (
            <Text style={styles.emptyOutline}>{t("editor.noOutline")}</Text>
          ) : null}

          {hasActions ? (
            <>
              <View style={styles.panelDivider} />
              <View style={styles.exportRow}>
                {onShare ? (
                  <ExportAction
                    label={t("editor.share")}
                    accessibilityLabel={t("editor.shareDocument")}
                    onPress={() => onShare()}
                  />
                ) : null}
                {onExport ? (
                  <ExportAction
                    label={t("editor.screenshot")}
                    accessibilityLabel={t("editor.screenshotDocument")}
                    onPress={() => onExport()}
                  />
                ) : null}
              </View>
            </>
          ) : null}
        </Animated.View>
      ) : null}
    </View>
  );
}

const makeStyles = (theme: ThemeDefinition) => StyleSheet.create({
  wrap: {
    position: "relative",
    zIndex: 20,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.borderSoft,
    backgroundColor: theme.colors.background,
  },
  titleBar: {
    position: "relative",
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 48,
  },
  titleRow: {
    alignItems: "center",
    justifyContent: "center",
  },
  titleCaret: {
    position: "absolute",
    right: -22,
    top: 0,
    bottom: 0,
    justifyContent: "center",
  },
  titleText: {
    flexShrink: 1,
    textAlign: "center",
    fontSize: 16,
    fontWeight: "600",
    letterSpacing: -0.01,
    color: theme.colors.text,
  },
  tocButton: {
    position: "absolute",
    right: THEME.spacing.xs,
    top: 0,
    bottom: 0,
    width: 40,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 2,
  },
  viewButton: {
    position: "absolute",
    left: THEME.spacing.xs,
    top: 0,
    bottom: 0,
    width: 40,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 2,
  },
  filesButtonPressed: { opacity: 0.5 },
  // Keep the title bar in the document flow, but float the outline over the
  // document so opening it never shifts the rendered Markdown.
  tocPanel: {
    position: "absolute",
    top: "100%",
    left: 0,
    right: 0,
    zIndex: 21,
    borderWidth: StyleSheet.hairlineWidth,
    borderTopWidth: 0,
    borderColor: theme.colors.borderSoft,
    borderBottomLeftRadius: 16,
    borderBottomRightRadius: 16,
    backgroundColor: theme.colors.background,
  },
  documentPanel: {
    borderWidth: 0,
    paddingTop: THEME.spacing.sm,
    paddingBottom: THEME.spacing.xs,
    shadowColor: theme.colors.shadow,
    shadowOpacity: 0.1,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 10 },
    elevation: 8,
  },
  panelDivider: {
    height: StyleSheet.hairlineWidth,
    marginTop: THEME.spacing.xs,
    marginHorizontal: THEME.spacing.lg,
    backgroundColor: theme.colors.borderSoft,
  },
  exportRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: THEME.spacing.lg,
    paddingTop: THEME.spacing.sm,
    paddingBottom: THEME.spacing.xs,
  },
  sectionLabel: {
    marginTop: THEME.spacing.sm,
    paddingHorizontal: THEME.spacing.lg + 8,
    paddingBottom: 2,
    fontSize: 11,
    fontWeight: "600",
    letterSpacing: 0.6,
    textTransform: "uppercase",
    color: theme.colors.textMuted,
  },
  emptyOutline: {
    paddingHorizontal: THEME.spacing.lg + 8,
    paddingVertical: THEME.spacing.md,
    fontSize: 14,
    color: theme.colors.textMuted,
  },
  tocScroll: {
    maxHeight: 260,
  },
  tocContent: {
    paddingVertical: THEME.spacing.sm,
  },
  tocRow: {
    paddingVertical: THEME.spacing.xs + 3,
    paddingRight: THEME.spacing.lg,
  },
  tocText: {
    fontSize: 15,
    lineHeight: 21,
    color: theme.colors.textSecondary,
  },
  tocTextFlat: {
    color: theme.colors.text,
  },
  tocTextTop: {
    color: theme.colors.text,
  },
  tocTextNested: {
    fontSize: 14,
    lineHeight: 20,
    color: theme.colors.textSecondary,
  },
});
